/**
 * R74 remediation history: the formal, chain-anchored record of MATERIAL remediation-link events, over the injected GovernanceStore.
 *
 * Two layers, deliberately separate:
 *   operational  the remediation link ledger (remediationDiscovery) holds current state, is bounded and mutable, and is processed on every poll. UNCHANGED.
 *   formal       this module: one governance record (kind REMEDIATION, payloadType TASK_LINK_EVENT) per material event, each superseding the previous (a linear hash-pointer chain),
 *                plus a head under the existing LINEAGE_HEAD family (kind remediation, root = review item id) holding the ordered entries and a head hash.
 * Material = a link was made (explicit marker / automatic strong match / human confirmation), a link was rejected by a human, or the finding recurred. A routine poll that changes
 * nothing derives no new event and therefore performs ZERO writes (and exactly one read: the head).
 * Atomicity: all new records and the new head commit in ONE conditional transaction expecting the head version read (the loser writes nothing). The operational ledger and this
 * history are two transactions; `reconcileHistory` derives the events from the operational ledger and appends whatever is missing, so a crash between them is healed by the next call
 * and a replay never duplicates (record id = derived from kind + idempotency key; an existing key is skipped).
 * VERIFIED corrections are NOT duplicated here: they are VERIFICATION records written by DecisionService.submitVerification (human, MANAGE_REMEDIATION), unchanged.
 */
import { NO_ACTOR, SYSTEM_JOB_ACTOR, parseActorRef, type ActorRef } from '../actorRef';
import { HEX64, UTC_ISO_PATTERN, byteLength, canonicalJson, compileStrict, contentHashOf, parseUtcIso, sha256Hex } from '../canonical';
import { PAYLOAD_VALIDATORS } from '../decisions/payloads';
import { LIMITS } from '../decisions/constants';
import type { GovernanceStore, StoreWrite } from '../decisions/ports';
import { createGovernanceRecord, deriveRecordId, validateGovernanceRecord, verifyLineage, type GovernanceRecord } from '../governanceRecord';
import { KVS_VALUE_BUDGET_BYTES, lineageHeadKey, recordKey } from '../storageKeys';
import type { LinkLedger } from '../remediationDiscovery/types';
import { LINK_EVENT_TYPE, type LinkEventKind, type LinkEventPayload } from '../decisions/linkEventPayload';

const opts = { payloadValidators: PAYLOAD_VALIDATORS };
const ITEM = /^rvw_[0-9a-f]{32}$/;
export const historyHeadKey = (reviewItemId: string): string => lineageHeadKey('REMEDIATION', reviewItemId);

export interface HistoryHead { schemaVersion: 1; reviewItemId: string; version: number; lastAtUtc: string; entries: Array<{ recordId: string; contentHash: string }>; headHash: string }
const headBody = (h: Omit<HistoryHead, 'headHash'>) => ({ schemaVersion: h.schemaVersion, reviewItemId: h.reviewItemId, version: h.version, lastAtUtc: h.lastAtUtc, entries: h.entries });
const checkHead = compileStrict({
  type: 'object', additionalProperties: false, required: ['schemaVersion', 'reviewItemId', 'version', 'lastAtUtc', 'entries', 'headHash'],
  properties: {
    schemaVersion: { const: 1 }, reviewItemId: { type: 'string', pattern: ITEM.source }, version: { type: 'integer', minimum: 1 }, lastAtUtc: { type: 'string', pattern: UTC_ISO_PATTERN },
    entries: { type: 'array', minItems: 1, maxItems: LIMITS.LEDGER_MAX_RECORDS, items: { type: 'object', additionalProperties: false, required: ['recordId', 'contentHash'], properties: { recordId: { type: 'string', pattern: '^rem_[0-9a-f]{32}$' }, contentHash: { type: 'string', pattern: HEX64.source } } } },
    headHash: { type: 'string', pattern: HEX64.source },
  },
});

export interface History { head: HistoryHead | null; cellVersion: number | null; records: GovernanceRecord[] }
export type HistoryLoad = { status: 'OK'; history: History } | { status: 'INVALID'; code: 'HISTORY_HEAD_INVALID' | 'HISTORY_RECORD_MISSING' | 'HISTORY_RECORD_INVALID' | 'HISTORY_LINEAGE_INVALID' | 'HISTORY_SUBJECT_INVALID' };

/** Load and fully re-verify (head hash, every record's hash and payload, subject binding, lineage: no fork, no dangling pointer, no time regression). Fails closed. */
export async function loadHistory(store: GovernanceStore, reviewItemId: string): Promise<HistoryLoad> {
  if (typeof reviewItemId !== 'string' || !ITEM.test(reviewItemId)) return { status: 'INVALID', code: 'HISTORY_SUBJECT_INVALID' };
  const cell = await store.get(historyHeadKey(reviewItemId));
  if (!cell) return { status: 'OK', history: { head: null, cellVersion: null, records: [] } };
  let parsed: unknown; try { parsed = JSON.parse(cell.value); } catch { return { status: 'INVALID', code: 'HISTORY_HEAD_INVALID' }; }
  if (checkHead(parsed).length > 0) return { status: 'INVALID', code: 'HISTORY_HEAD_INVALID' };
  const head = parsed as HistoryHead;
  if (head.reviewItemId !== reviewItemId || head.headHash !== contentHashOf(headBody(head))) return { status: 'INVALID', code: 'HISTORY_HEAD_INVALID' };
  const records: GovernanceRecord[] = [];
  for (const e of head.entries) {
    const rc = await store.get(recordKey('REMEDIATION', e.recordId));
    if (!rc) return { status: 'INVALID', code: 'HISTORY_RECORD_MISSING' };
    let raw: unknown; try { raw = JSON.parse(rc.value); } catch { return { status: 'INVALID', code: 'HISTORY_RECORD_INVALID' }; }
    const v = validateGovernanceRecord(raw, opts);
    const p = v.ok ? (v.value.payload as unknown as LinkEventPayload) : null;
    if (!v.ok || v.value.recordId !== e.recordId || v.value.contentHash !== e.contentHash || v.value.kind !== 'REMEDIATION' || !p || p.payloadType !== LINK_EVENT_TYPE || p.reviewItemId !== reviewItemId || p.sequence !== records.length + 1) return { status: 'INVALID', code: 'HISTORY_RECORD_INVALID' };
    records.push(v.value);
  }
  if (!verifyLineage(records, opts).ok) return { status: 'INVALID', code: 'HISTORY_LINEAGE_INVALID' };
  return { status: 'OK', history: { head, cellVersion: cell.version, records } };
}

export interface HistoryItem { reviewItemId: string; findingId: string; projectId: string; observedIn: { snapshotId: string; contentHash: string } }
interface Spec { event: LinkEventKind; issueId: string; source: LinkEventPayload['source']; confidence: LinkEventPayload['confidence']; signals: string[]; humanAction: boolean; observationHash: string | null; discriminator: string; atMs: number | null; actor: ActorRef }
const SIGNAL = /^[A-Z][A-Z0-9_]{2,59}$/;
/** Idempotency key: the same material event (item, kind, issue, discriminator) is always the same key, hence the same record id. */
export const eventKey = (reviewItemId: string, event: LinkEventKind, issueId: string, discriminator: string): string => `rlh.${sha256Hex(canonicalJson({ reviewItemId, event, issueId, discriminator })).slice(0, 40)}`;

/** The material events the operational ledger currently proves (pure). A human confirmation is attributed to the stored pseudonym; a rejection's actor is not kept in the ledger (NONE). */
export function deriveEvents(ledger: LinkLedger): Spec[] {
  const out: Spec[] = [];
  for (const l of ledger.links) {
    const human = l.source === 'HUMAN_CONFIRMED';
    const a = human && l.confirmedByRef ? parseActorRef({ kind: 'PSEUDONYM', ref: l.confirmedByRef }) : null;
    out.push({ event: 'LINKED', issueId: l.issueId, source: l.source, confidence: l.confidenceAtLink, signals: [...new Set((l.signals ?? []).filter(s => SIGNAL.test(s)))].sort(), humanAction: human, observationHash: null, discriminator: l.idempotencyKey ?? String(l.linkedAtMs), atMs: l.linkedAtMs, actor: a && a.ok ? a.value : human ? NO_ACTOR : SYSTEM_JOB_ACTOR });
    if (l.retired && l.retiredReason?.startsWith('REJECTED:')) out.push({ event: 'LINK_REJECTED', issueId: l.issueId, source: null, confidence: null, signals: [], humanAction: true, observationHash: null, discriminator: l.retiredReason.slice(9), atMs: null, actor: NO_ACTOR });
  }
  for (const e of ledger.events) if (e.kind === 'RECURRED') out.push({ event: 'RECURRED', issueId: e.issueId, source: null, confidence: null, signals: [], humanAction: false, observationHash: e.evidenceHash, discriminator: e.evidenceHash, atMs: e.atMs, actor: SYSTEM_JOB_ACTOR });
  return out;
}

export type ReconcileResult = { status: 'UNCHANGED' | 'APPENDED'; appended: number } | { status: 'CONFLICT' | 'FULL' | 'REFUSED' | 'INVALID'; code: string; appended: 0 };

/**
 * Append every derived material event that is not yet anchored, in ONE transaction (records + head). Never writes when nothing is missing. `nowMs` stamps events that carry no time of
 * their own (rejections) and is never earlier than the chain's last record. Refuses a ledger that does not belong to `item` and an item without a valid evidence reference.
 */
export async function reconcileHistory(store: GovernanceStore, item: HistoryItem, ledger: LinkLedger, nowMs: number): Promise<ReconcileResult> {
  if (!item || !ITEM.test(item.reviewItemId) || !ledger || ledger.reviewItemId !== item.reviewItemId || ledger.findingId !== item.findingId || ledger.projectId !== item.projectId) return { status: 'REFUSED', code: 'HISTORY_LEDGER_ITEM_MISMATCH', appended: 0 };
  if (!item.observedIn || typeof item.observedIn.snapshotId !== 'string' || typeof item.observedIn.contentHash !== 'string') return { status: 'REFUSED', code: 'HISTORY_EVIDENCE_REF_MISSING', appended: 0 };
  const specs = deriveEvents(ledger);
  if (specs.length === 0) return { status: 'UNCHANGED', appended: 0 };
  const loaded = await loadHistory(store, item.reviewItemId);
  if (loaded.status === 'INVALID') return { status: 'INVALID', code: loaded.code, appended: 0 };
  const { head, cellVersion, records } = loaded.history;
  const have = new Set(records.map(r => r.recordId));
  const missing = specs.filter(s => !have.has(deriveRecordId('REMEDIATION', eventKey(item.reviewItemId, s.event, s.issueId, s.discriminator))));
  if (missing.length === 0) return { status: 'UNCHANGED', appended: 0 };
  if (records.length + missing.length > LIMITS.LEDGER_MAX_RECORDS) return { status: 'FULL', code: 'HISTORY_FULL', appended: 0 };
  const batch = missing.slice(0, 24);   // one transaction holds at most 25 writes: 24 records + the head; the rest follow on the next call
  let prevMs = records.length ? (parseUtcIso(records[records.length - 1].createdAtUtc) as number) : 0;
  const added: GovernanceRecord[] = [];
  let prev: GovernanceRecord | null = records[records.length - 1] ?? null;
  for (const s of batch) {
    prevMs = Math.max(prevMs, s.atMs ?? nowMs, 0);
    const payload: LinkEventPayload = { payloadType: LINK_EVENT_TYPE, payloadVersion: 1, sequence: records.length + added.length + 1, reviewItemId: item.reviewItemId, findingId: item.findingId, projectId: item.projectId, event: s.event, issueId: s.issueId, source: s.source, confidence: s.confidence, signals: s.signals, humanAction: s.humanAction, evidence: { snapshotId: item.observedIn.snapshotId, contentHash: item.observedIn.contentHash }, observationHash: s.observationHash };
    const r = createGovernanceRecord({ kind: 'REMEDIATION', idempotencyKey: eventKey(item.reviewItemId, s.event, s.issueId, s.discriminator), createdAtUtc: new Date(prevMs).toISOString(), actor: s.actor, payload: payload as unknown as Record<string, unknown>, supersedes: prev ? { recordId: prev.recordId, contentHash: prev.contentHash } : null }, opts);
    if (!r.ok) return { status: 'REFUSED', code: r.errors[0] ?? 'HISTORY_RECORD_REFUSED', appended: 0 };
    added.push(r.value); prev = r.value;
  }
  const body = { schemaVersion: 1 as const, reviewItemId: item.reviewItemId, version: (head?.version ?? 0) + 1, lastAtUtc: added[added.length - 1].createdAtUtc, entries: [...(head?.entries ?? []), ...added.map(r => ({ recordId: r.recordId, contentHash: r.contentHash }))] };
  const headValue = canonicalJson({ ...body, headHash: contentHashOf(headBody(body)) });
  if (byteLength(headValue) > KVS_VALUE_BUDGET_BYTES) return { status: 'FULL', code: 'HISTORY_HEAD_TOO_LARGE', appended: 0 };
  const writes: StoreWrite[] = [...added.map(r => ({ key: recordKey('REMEDIATION', r.recordId), expectVersion: null, value: canonicalJson(r) })), { key: historyHeadKey(item.reviewItemId), expectVersion: cellVersion, value: headValue }];
  const t = await store.transact(writes);
  return t.status === 'COMMITTED' ? { status: 'APPENDED', appended: added.length } : { status: 'CONFLICT', code: 'HISTORY_VERSION_CONFLICT', appended: 0 };
}
