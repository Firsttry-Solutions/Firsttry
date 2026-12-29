/**
 * Runtime adapters that connect Lane 3B (decisions) to Lane 3A (campaign records) and to the real committed evidence of the product (R66 Integration D).
 * Read-only use of Lane 3A's exported contracts (checkDecisionTarget, CAMPAIGN_HEAD_PREFIX, payload accessors); nothing of Lane 3A is edited.
 *
 *   createReviewItemPort       ReviewItemPort over the real REVIEW_ITEM / CAMPAIGN records (head -> record, hash checked). The review item id IS the item root record id.
 *   createCampaignSignoffPort  CampaignSignoffPort: the campaign head record; reviewerActors = every item assignee (ACTOR) and every decision actor of the campaign's items.
 *   createDecisionSummaryProvider  Lane 3A DecisionSummaryProvider over the decision ledgers (outcomes Lane 3A does not know are omitted, see limitation in the report).
 *   createOutcomeEvidencePort  OutcomeEvidencePort over the product's stored snapshots (ft:snapshot:governance:<ms>), classified with findingLifecycle.compareFindings
 *                              (which wraps classifyFindings). Legacy, truncated, partial or missing evidence is never classified as resolved.
 *   nextItemIds                resumable enumeration of review item ids across all campaigns (bounded, opaque cursor).
 */
import type { AuthorityBasis } from '../../domain/enterprise/collection/authority';
import { authorityBasisOfLoaded } from './evidenceAuthorityBasis';
import { evidenceRawDays } from '../../domain/enterprise/evidenceTtl';
import type { Clock } from '../../domain/enterprise/sharedContracts';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { parseActorRef, type ActorRef } from '../../domain/enterprise/actorRef';
import { HEX64, parseUtcIso } from '../../domain/enterprise/canonical';
import { validateGovernanceRecord, type GovernanceRecord } from '../../domain/enterprise/governanceRecord';
import { lineageHeadKey, recordKey } from '../../domain/enterprise/storageKeys';
import { summarizeCoverage, type CollectionContext, type EvidenceRef } from '../../domain/enterprise/evidenceRef';
import { RETENTION_POLICY } from '../../domain/enterprise/retention';
import { campaignPayloadOf, campaignPayloadValidators, itemPayloadOf } from '../../domain/enterprise/campaigns/payloads';
import { checkDecisionTarget } from '../../domain/enterprise/campaigns/contracts';
import { CAMPAIGN_HEAD_PREFIX, type DecisionSummaryProvider } from '../../domain/enterprise/campaigns/service';
import type { ItemDecisionSummary } from '../../domain/enterprise/campaigns/types';
import { DECISION_OUTCOMES as CAMPAIGN_OUTCOMES } from '../../domain/enterprise/campaigns/types';
import type { CampaignSignoffPort, EvidenceObservation, GovernanceStore, OutcomeEvidencePort, ReviewItemPort, ReviewItemView } from '../../domain/enterprise/decisions';
import { decisionState, loadLedger, currentDecision, payloadOf, type DecisionPayload } from '../../domain/enterprise/decisions';
import { compareFindings, MAX_FINDING_KEYS } from '../../resolvers/findingLifecycle';
import { resolveAssignee, type AttributionPort } from '../../domain/enterprise/campaigns/attributionView';
import { ERASED_ACTOR_REF } from '../../domain/enterprise/roleAssignments';
import type { AssigneeRef } from '../../domain/enterprise/campaigns/types';
import { contributorKey, contributorPrefix, contributorReadyKey, isContributorToken } from '../../domain/enterprise/campaigns/contributorIndex';
import { campaignContributorToken } from '../../domain/enterprise/attributionBinding';

/** The read side of Lane 3A's CampaignKv (its Forge adapter is Integration C's). */
export interface CampaignRecordReader {
  get(key: string): Promise<string | null>;
  listKeys(prefix: string, cursor: string | null, limit: number): Promise<{ keys: string[]; next: string | null }>;
}
/** Everything the decision runtime needs besides the ports of EnterpriseDeps. `kv` holds the product's plain-KVS snapshots. */
export interface DecisionRuntimeDeps { readonly kv: KvStore; readonly clock: Clock; readonly governance: GovernanceStore; readonly campaigns: CampaignRecordReader }

const ITEM_ID = /^rvw_[0-9a-f]{32}$/;
export const SNAPSHOT_KEY = /^ft:snapshot:governance:(\d{1,16})$/;
export const INDEX_KEY = 'ft:snapshot:index:v1';
export const PRODUCT_SNAPSHOT_SCHEMA = 'ecl.snapshot@1';
const DAY_MS = 86_400_000;
const SIGNOFF_ITEM_BUDGET = 1000;
const fail = (code: string): never => { throw new Error(code); };
/** Typed reason / code when a keyed (v2) assignee cannot be resolved because the attribution port is absent or failing. NEVER treated as "no assignee" or as a legacy value. */
export const ASSIGNEE_ATTRIBUTION_UNAVAILABLE = 'ASSIGNEE_ATTRIBUTION_UNAVAILABLE';

/**
 * The item's assignee as the decision contract needs it. Legacy plain ACTOR / ROLE_SLOT records resolve without the port; a keyed ACTOR_COMMITTED one resolves ONLY through
 * the installation's attribution port (verified slot link). Unverifiable / erased / replayed links resolve to the ERASED sentinel (matches nobody). A committed assignee with
 * no usable port is UNAVAILABLE: explicit, no fallback to any legacy interpretation.
 */
async function resolveItemAssignee(item: GovernanceRecord, port: AttributionPort | null | undefined): Promise<{ status: 'OK'; assignee: AssigneeRef | null } | { status: 'UNAVAILABLE' }> {
  const a = itemPayloadOf(item).assignment?.assignee as { kind: string } | undefined;
  if (a && a.kind === 'ACTOR_COMMITTED' && !port) return { status: 'UNAVAILABLE' };
  try { return { status: 'OK', assignee: await resolveAssignee(item, port ?? null) }; } catch { return { status: 'UNAVAILABLE' }; }
}

function parseJson(text: string, code: string): unknown {
  try { return JSON.parse(text); } catch (e) { if (e instanceof SyntaxError) return fail(code); throw e; }
}
async function readRecord(r: CampaignRecordReader, kind: 'CAMPAIGN' | 'REVIEW_ITEM', headKey: string, code: string): Promise<GovernanceRecord | null> {
  const ht = await r.get(headKey);
  if (ht === null) return null;
  const head = parseJson(ht, `STORAGE_CORRUPT:${code}_HEAD`) as { recordId?: unknown; contentHash?: unknown };
  if (!head || typeof head.recordId !== 'string' || typeof head.contentHash !== 'string' || !HEX64.test(head.contentHash)) return fail(`STORAGE_CORRUPT:${code}_HEAD`);
  const rt = await r.get(recordKey(kind, head.recordId));
  if (rt === null) return fail(`STORAGE_INCONSISTENT:${code}_HEAD_WITHOUT_RECORD`);
  const v = validateGovernanceRecord(parseJson(rt, `STORAGE_CORRUPT:${code}_RECORD`), { payloadValidators: campaignPayloadValidators });
  if (!v.ok || v.value.contentHash !== head.contentHash) return fail(`STORAGE_CORRUPT:${code}_RECORD`);
  return v.value;
}
export const loadCampaignRecord = (r: CampaignRecordReader, rootId: string) => readRecord(r, 'CAMPAIGN', lineageHeadKey('CAMPAIGN', rootId), 'CAMPAIGN');
export const loadItemRecord = (r: CampaignRecordReader, rootId: string) => readRecord(r, 'REVIEW_ITEM', lineageHeadKey('REVIEW_ITEM', rootId), 'ITEM');

// ---- ReviewItemPort -------------------------------------------------------------------------------------------------------------------------------

export interface ReviewItemPortOptions {
  /** When set (recordDecision only), the item is REVIEWABLE only if this actor is the item's ACTOR assignee. A ROLE_SLOT assignee never matches (no persisted role assignment exists). */
  readonly enforceAssignee?: ActorRef;
  /** The installation's attribution port (resolves keyed ACTOR_COMMITTED assignees). Absent or null: keyed assignees are UNAVAILABLE (typed), never legacy. */
  readonly attribution?: AttributionPort | null;
}
export { findingIdOfItem } from '../../domain/enterprise/campaigns/priorityIndex';
import { findingIdOfItem } from '../../domain/enterprise/campaigns/priorityIndex';

export function createReviewItemPort(reader: CampaignRecordReader, opts: ReviewItemPortOptions = {}): ReviewItemPort {
  return {
    async getReviewItem(reviewItemId: string): Promise<ReviewItemView | null> {
      if (typeof reviewItemId !== 'string' || !ITEM_ID.test(reviewItemId)) return null;
      const item = await loadItemRecord(reader, reviewItemId);
      if (!item) return null;
      const ip = itemPayloadOf(item);
      if (ip.rootRecordId !== reviewItemId) return fail('STORAGE_CORRUPT:ITEM_ROOT_MISMATCH');
      const campaign = await loadCampaignRecord(reader, ip.campaign.recordId);
      if (!campaign) return fail('STORAGE_INCONSISTENT:ITEM_WITHOUT_CAMPAIGN');
      const cp = campaignPayloadOf(campaign);
      const reasons: string[] = [];
      const t = checkDecisionTarget({ itemRecordId: ip.rootRecordId, campaignId: cp.rootRecordId, evidenceContentHash: cp.evidence.contentHash }, campaign, item);
      if (t.ok === false) reasons.push(t.code);
      if (ip.projectId === null) reasons.push('ITEM_HAS_NO_PROJECT_IDENTITY');
      if (opts.enforceAssignee) {
        const r = await resolveItemAssignee(item, opts.attribution);
        if (r.status === 'UNAVAILABLE') reasons.push(ASSIGNEE_ATTRIBUTION_UNAVAILABLE);
        else {
          const a = r.assignee;
          if (!(a && a.kind === 'ACTOR' && a.ref !== ERASED_ACTOR_REF && opts.enforceAssignee.kind === 'PSEUDONYM' && a.ref === opts.enforceAssignee.ref)) reasons.push('REVIEWER_NOT_ASSIGNED');
        }
      }
      return {
        reviewItemId, campaignId: cp.rootRecordId, state: reasons.length === 0 ? 'REVIEWABLE' : 'NOT_REVIEWABLE', notReviewableReasons: [...new Set(reasons)].sort(),
        findingId: findingIdOfItem(ip.itemKey, ip.itemType, ip.evidenceSupport), projectId: ip.projectId ?? 'SITE',
        observedIn: cp.evidence, policyVersion: { policyId: cp.template.templateId, version: cp.template.version, contentHash: cp.templateHash },
      } as ReviewItemView;
    },
  };
}

// ---- enumeration ------------------------------------------------------------------------------------------------------------------------------------

interface ScanState { listCursor: string | null; exhausted: boolean; camp: string | null; itemIds: string[]; idx: number }
const encode = (s: ScanState): string => Buffer.from(JSON.stringify(s), 'utf8').toString('base64url');
function decode(c: string | null): ScanState {
  if (c === null) return { listCursor: null, exhausted: false, camp: null, itemIds: [], idx: 0 };
  if (typeof c !== 'string' || c.length > 100_000 || !/^[A-Za-z0-9_-]+$/.test(c)) return fail('SCAN_CURSOR_INVALID');
  const s = parseJson(Buffer.from(c, 'base64url').toString('utf8'), 'SCAN_CURSOR_INVALID') as ScanState;
  const ok = s && (s.listCursor === null || typeof s.listCursor === 'string') && typeof s.exhausted === 'boolean' && (s.camp === null || typeof s.camp === 'string')
    && Array.isArray(s.itemIds) && s.itemIds.every((i) => typeof i === 'string' && ITEM_ID.test(i)) && Number.isInteger(s.idx) && s.idx >= 0 && s.idx <= s.itemIds.length;
  return ok ? s : fail('SCAN_CURSOR_INVALID');
}
/** Up to `max` review item ids across all campaigns, in storage order, and an opaque cursor (null when the enumeration is complete). Corrupt campaign records propagate. */
export async function nextItemIds(reader: CampaignRecordReader, cursor: string | null, max: number): Promise<{ ids: string[]; next: string | null }> {
  const s = decode(cursor);
  const ids: string[] = [];
  while (ids.length < max) {
    if (s.camp === null) {
      if (s.exhausted) return { ids, next: null };
      const page = await reader.listKeys(CAMPAIGN_HEAD_PREFIX, s.listCursor, 1);
      if (page.keys.length === 0) return { ids, next: null };
      const key = page.keys[0];
      const root = key.slice(key.lastIndexOf(':') + 1);
      const rec = await loadCampaignRecord(reader, root);
      s.listCursor = page.next; s.exhausted = page.next === null; s.camp = key;
      s.itemIds = rec ? [...campaignPayloadOf(rec).itemRecordIds] : []; s.idx = 0;
    }
    while (s.idx < s.itemIds.length && ids.length < max) ids.push(s.itemIds[s.idx++]);
    if (s.idx >= s.itemIds.length) { s.camp = null; s.itemIds = []; s.idx = 0; }
  }
  const done = s.camp === null && s.exhausted;
  return { ids, next: done ? null : encode(s) };
}

// ---- CampaignSignoffPort ----------------------------------------------------------------------------------------------------------------------------

export function createCampaignSignoffPort(reader: CampaignRecordReader, store: GovernanceStore, attribution?: AttributionPort | null): CampaignSignoffPort {
  return {
    async getCampaignSignoff(campaignId: string, approver?: ActorRef) {
      if (typeof campaignId !== 'string' || !/^cmp_[0-9a-f]{32}$/.test(campaignId)) return null;
      const rec = await loadCampaignRecord(reader, campaignId);
      if (!rec) return null;
      const cp = campaignPayloadOf(rec);
      const state = cp.status === 'CLOSING' ? 'OPEN_FOR_SIGNOFF' as const : 'NOT_OPEN' as const;
      // R77 FUTUREINT: a campaign created with the contributor index answers "is this approver a contributor" in 2 reads + 1 one-page listing, whatever its size (no per-item reads). Unmarked (older)
      // campaigns, or a call without an approver, keep the item scan below.
      if (approver && approver.kind === 'PSEUDONYM' && typeof approver.ref === 'string' && (await reader.get(contributorReadyKey(cp.rootRecordId))) !== null) {
        const base = { campaignId, recordId: cp.rootRecordId, contentHash: rec.contentHash, state, reviewerActors: [] as ActorRef[] };
        if (!attribution) return { ...base, state: 'NOT_OPEN', attributionUnavailable: true };
        let isContributor = false;
        try {
          const key = await attribution.keyFor(approver.ref as string);
          if (key !== null) isContributor = (await reader.get(contributorKey(cp.rootRecordId, campaignContributorToken(key, attribution.scopeDigest, cp.rootRecordId)))) !== null;
        } catch { return { ...base, state: 'NOT_OPEN', attributionUnavailable: true }; }
        const prefix = contributorPrefix(cp.rootRecordId);
        const page = await reader.listKeys(prefix, null, 3);
        return { ...base, contributorIndex: { approverIsContributor: isContributor, hasContributors: page.keys.some((k) => isContributorToken(k.slice(prefix.length))) } };
      }
      if (cp.itemRecordIds.length > SIGNOFF_ITEM_BUDGET) return fail('SIGNOFF_CONTRIBUTOR_SCAN_BUDGET_EXCEEDED');
      const actors = new Map<string, ActorRef>();
      for (const id of cp.itemRecordIds) {
        const item = await loadItemRecord(reader, id);
        const r = item ? await resolveItemAssignee(item, attribution) : null;
        if (r && r.status === 'UNAVAILABLE') return { campaignId, recordId: cp.rootRecordId, contentHash: rec.contentHash, state: 'NOT_OPEN', reviewerActors: [], attributionUnavailable: true };
        const a = r && r.status === 'OK' ? r.assignee : null;
        if (a && a.kind === 'ACTOR' && a.ref !== ERASED_ACTOR_REF) { const p = parseActorRef({ kind: 'PSEUDONYM', ref: a.ref }); if (p.ok) actors.set(a.ref, p.value); }
        const l = await loadLedger(store, { kind: 'ITEM', id });
        if (l.status === 'INVALID') return fail(`SIGNOFF_LEDGER_${l.code}`);
        for (const r of l.ledger.records) if (r.kind === 'DECISION' && r.actor.kind === 'PSEUDONYM') actors.set(r.actor.ref as string, r.actor);
      }
      return { campaignId, recordId: cp.rootRecordId, contentHash: rec.contentHash, state, reviewerActors: [...actors.values()] };
    },
  };
}

// ---- DecisionSummaryProvider (for Lane 3A's progress) ----------------------------------------------------------------------------------------------

export function createDecisionSummaryProvider(store: GovernanceStore): DecisionSummaryProvider {
  return {
    async summariesFor(itemRecordIds: readonly string[]): Promise<ItemDecisionSummary[]> {
      const out: ItemDecisionSummary[] = [];
      for (const id of itemRecordIds) {
        if (!ITEM_ID.test(id)) continue;
        const l = await loadLedger(store, { kind: 'ITEM', id });
        if (l.status === 'INVALID') return fail(`SUMMARY_LEDGER_${l.code}`);
        const d = currentDecision(l.ledger.records);
        if (!d) continue;
        const p = payloadOf<DecisionPayload>(d);
        if (!(CAMPAIGN_OUTCOMES as readonly string[]).includes(p.outcome)) continue;   // CONFIRM_ACCESS / REVOKE_REQUESTED are unknown to Lane 3A: omitted, never relabelled
        out.push({ itemRecordId: id, outcome: p.outcome as ItemDecisionSummary['outcome'], decisionRecordId: d.recordId, decidedAtUtc: d.createdAtUtc, approved: decisionState(l.ledger.records, d) === 'APPROVED' });
      }
      return out;
    },
  };
}

// ---- OutcomeEvidencePort ----------------------------------------------------------------------------------------------------------------------------

import { materializeShardedSnapshot } from './shardedSnapshot';
import { createHash } from 'crypto';
import { canonicalizeToJSON } from '../../canonicalize';
export interface OutcomeEvidenceOptions { readonly kv: KvStore; readonly clock: Clock; /** Collection context of a snapshot (a committed scheduled run); default ADMIN_INITIATED. */ readonly contextOf?: (snapshotId: string) => CollectionContext | null }

const snapshotAgeExpired = (key: string, nowMs: number): boolean => {
  const m = SNAPSHOT_KEY.exec(key);
  return !m || nowMs - Number(m[1]) >= evidenceRawDays() * DAY_MS;
};
const obj = (v: unknown): Record<string, any> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : null);

function evidenceRefOf(key: string, payload: Record<string, any>, entry: Record<string, any> | null, context: CollectionContext, ms: number, sharded = false): EvidenceRef | null {
  const hash = payload.canonicalHash;
  if (typeof hash !== 'string' || !HEX64.test(hash)) return null;
  const inv: any[] = Array.isArray(payload.projectInventory) ? payload.projectInventory : [];
  const identity = inv.every((p) => p && p.id !== undefined && p.id !== null && String(p.id) !== '');
  const cov = payload.collection?.coverage;
  const at = typeof payload.collection?.collectedAtUtc === 'string' && parseUtcIso(payload.collection.collectedAtUtc) !== null ? payload.collection.collectedAtUtc : new Date(ms).toISOString();
  const truncated = !!entry && (entry.findingKeysTruncated === true || (entry.findingKeysTruncated === undefined && Array.isArray(entry.findingKeys) && entry.findingKeys.length >= MAX_FINDING_KEYS));
  const coverage = cov && cov.version === 1
    ? summarizeCoverage(cov, { historyTruncated: truncated, projectIdentityPresent: identity })
    : { legacy: true, overall: 'UNKNOWN' as const, datasets: { accounts: 'UNKNOWN', projects: 'UNKNOWN', projectSchemeMapping: 'UNKNOWN', projectRoles: 'UNKNOWN', permissionSchemes: 'UNKNOWN' } as any, projectsBasis: 'LEGACY', historyTruncated: truncated, projectIdentityPresent: identity };
  return { snapshotId: key, contentHash: hash, hashKind: sharded ? 'CONTENT_HASH' : 'CANONICAL_HASH', evidenceSchemaVersion: sharded ? String(payload.schemaVersion) : PRODUCT_SNAPSHOT_SCHEMA, collectionContext: context, collectedAtUtc: at, coverage };
}

/** A snapshot by id: a legacy governance snapshot key, or the id of a COMMITTED SHARDED run (materialised, R68 B1). null = missing or past retention. */
async function loadSnapshot(o: OutcomeEvidenceOptions, id: string, now: number): Promise<{ payload: Record<string, any> | 'INACCESSIBLE'; ms: number; context: CollectionContext | null; entry: Record<string, any> | null; sharded: boolean; authorityBasis?: AuthorityBasis } | null> {
  if (SNAPSHOT_KEY.test(id)) {
    if (snapshotAgeExpired(id, now)) return null;
    const raw = await o.kv.get(id); if (raw === undefined || raw === null) return null;
    const payload = obj(raw); if (!payload) return { payload: 'INACCESSIBLE', ms: 0, context: null, entry: null, sharded: false };
    // Corrupted evidence is refused: the stored content must still hash to the canonical hash it records (a changed snapshot can never verify a remediation).
    if (typeof payload.canonicalHash !== 'string' || createHash('sha256').update(canonicalizeToJSON({ ...payload, canonicalHash: '' })).digest('hex') !== payload.canonicalHash) return { payload: 'INACCESSIBLE', ms: 0, context: null, entry: null, sharded: false };
    const idx = obj(await o.kv.get(INDEX_KEY));
    const entry = (Array.isArray(idx?.entries) ? (idx!.entries as any[]) : []).find((e) => e && e.snapshotId === id) ?? null;
    return { payload, ms: Number(SNAPSHOT_KEY.exec(id)![1]), context: o.contextOf?.(id) ?? 'ADMIN_INITIATED', entry: obj(entry), sharded: false };
  }
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(id)) return null;
  const m = await materializeShardedSnapshot(o.kv, id);
  if (m.status !== 'OK') return null;
  const ms = Date.parse(m.probe.run.createdAtUtc);
  if (!Number.isFinite(ms) || now - ms >= evidenceRawDays() * DAY_MS) return null;
  return { payload: m.snapshot, ms, context: m.probe.run.collectionContext as CollectionContext, entry: null, sharded: true, authorityBasis: authorityBasisOfLoaded(true, m.probe.manifests) };
}

export function createOutcomeEvidencePort(o: OutcomeEvidenceOptions): OutcomeEvidencePort {
  return {
    async observe(i): Promise<EvidenceObservation> {
      const now = o.clock.nowMs();
      const loaded = await loadSnapshot(o, i.candidateSnapshotId, now);
      if (loaded === null) return { availability: 'MISSING' };
      if (loaded.payload === 'INACCESSIBLE') return { availability: 'INACCESSIBLE' };
      const cand = loaded.payload;
      const ref = evidenceRefOf(i.candidateSnapshotId, cand, loaded.entry, loaded.context ?? 'ADMIN_INITIATED', loaded.ms, loaded.sharded);
      if (!ref) return { availability: 'INACCESSIBLE' };
      // S1b: a single-value (legacy) snapshot has no provable collection authority (its context is a schema placeholder); a sharded run is judged per dataset the assertion needs.
      const authorityBasis: AuthorityBasis = loaded.sharded && loaded.authorityBasis ? loaded.authorityBasis : authorityBasisOfLoaded(false, null);
      const base = (a: string) => ({ availability: 'AVAILABLE' as const, evidenceRef: ref, lifecycleState: a, findingId: i.findingId, projectId: i.projectId, authorityBasis });
      // The earlier side is read from the COMPLETE stored baseline snapshot, never from the capped history index (C06).
      let basePayload: Record<string, any> | null = null;
      { const b = await loadSnapshot(o, i.baselineSnapshotId, now); if (b && b.payload !== 'INACCESSIBLE') basePayload = b.payload; }
      if (!basePayload) return base('COVERAGE_INCOMPLETE');
      const inv: any[] = Array.isArray(basePayload.projectInventory) ? basePayload.projectInventory : [];
      const keyOfProject = inv.find((p) => p && String(p.id ?? '') === i.projectId)?.key;
      const present = keyOfProject !== undefined && ((basePayload.accessGrants?.findings ?? []) as any[]).some((f) => f && f.id === i.findingId && f.severity !== 'INFO' && Array.isArray(f.appliesTo) && f.appliesTo.includes(String(keyOfProject)));
      if (!present) return base('COVERAGE_INCOMPLETE');
      const older = { snapshotId: i.baselineSnapshotId, grantsStatus: basePayload.accessGrants?.status ?? null, findingKeys: [`${i.findingId}:${String(keyOfProject)}`], findingKeysTruncated: false, findingProjectIds: { [String(keyOfProject)]: i.projectId } };
      const cmp = compareFindings(older, { snapshotId: i.candidateSnapshotId, findingKeys: [] }, { ...cand, snapshotId: i.candidateSnapshotId });
      if (!cmp) return base('COVERAGE_INCOMPLETE');
      const state = cmp.stillPresent >= 1 ? 'RISK_REMAINS' : cmp.resolved.length === 1 ? 'RESOLVED_VERIFIED' : cmp.notVisible.length === 1 ? 'NOT_VISIBLE' : cmp.verificationFailed.length === 1 ? 'VERIFICATION_FAILED' : 'COVERAGE_INCOMPLETE';
      return base(state);
    },
  };
}
