/**
 * R74/R75 remediation history: the formal, chain-anchored record of MATERIAL remediation-link events, over the injected GovernanceStore.
 *
 * Two layers, deliberately separate:
 *   operational  the remediation link ledger (remediationDiscovery): ONE authoritative state per stable finding+resource identity (`fsc_`), else per review item (`rvw_`).
 *   formal       this module: one governance record (kind REMEDIATION, payloadType TASK_LINK_EVENT v2) per material event, each superseding the previous (a linear hash-pointer
 *                chain), plus a head under the existing LINEAGE_HEAD family keyed by the SUBJECT id (the authoritative state, never a campaign item).
 * Durability (R75): `planAppend` returns the writes that anchor every not-yet-anchored event; RemediationDiscoveryService commits them in the SAME entity transaction as the
 * operational state (all-or-nothing, within 25 operations), and `reconcileHistory` runs the same plan standalone (the system pump heals any divergence). Replays never duplicate
 * (record id = kind + idempotency key). Capacity: a head holds LEDGER_MAX_RECORDS entries; beyond it the chain ROLLS into a continuation segment (archived head + new current head,
 * one pointer chain), so no event is ever refused or truncated for length.
 * Ordering: the chain position is the anchoring order; the TRUE order is (payload.eventAtUtc, eventId), exposed by `readHistory`. Reconciliation time is never written as an event time.
 * VERIFIED corrections are NOT duplicated here: they are VERIFICATION records written by DecisionService.submitVerification, unchanged.
 */
import { NO_ACTOR, SYSTEM_JOB_ACTOR, parseActorRef, type ActorRef } from '../actorRef';
import { commitmentOf, validateActorLink, type ActorLink } from '../actorLink';
import { V1_LEGACY_VERDICT, histCtx, verifyBoundAttribution } from '../attributionMigration';
import { HEX64, UTC_ISO_PATTERN, byteLength, canonicalJson, compileStrict, contentHashOf, parseUtcIso, sha256Hex } from '../canonical';
import { PAYLOAD_VALIDATORS } from '../decisions/payloads';
import { LIMITS } from '../decisions/constants';
import type { GovernanceStore, StoreWrite } from '../decisions/ports';
import { createGovernanceRecord, deriveRecordId, validateGovernanceRecord, type GovernanceRecord } from '../governanceRecord';
import { KVS_VALUE_BUDGET_BYTES, lineageHeadKey, recordKey } from '../storageKeys';
import { CONTEXT_POLICY } from '../remediationDiscovery/context';
import type { LinkLedger } from '../remediationDiscovery/types';
import { LINK_EVENT_TYPE, type LinkEventKind, type LinkEventPayload } from '../decisions/linkEventPayload';

const opts = { payloadValidators: PAYLOAD_VALIDATORS };
const SUBJECT = /^(rvw|fsc)_[0-9a-f]{32}$/;
const ITEM = /^rvw_[0-9a-f]{32}$/;
/** Head of the CURRENT segment of a subject; archived segments live at `<subject>-s<n>`. */
export const historyHeadKey = (subjectId: string): string => lineageHeadKey('REMEDIATION', subjectId);
const segmentKey = (subjectId: string, n: number): string => lineageHeadKey('REMEDIATION', `${subjectId}-s${n}`);
/** Operations one entity transaction may hold (Forge: 25, each key once). */
export const TX_MAX_OPS = 25;

export interface HistoryHead { schemaVersion: 1; subjectId: string; segment: number; prior: { headHash: string } | null; version: number; lastAtUtc: string; entries: Array<{ recordId: string; contentHash: string }>; headHash: string }
const headBody = (h: Omit<HistoryHead, 'headHash'>) => ({ schemaVersion: h.schemaVersion, subjectId: h.subjectId, segment: h.segment, prior: h.prior, version: h.version, lastAtUtc: h.lastAtUtc, entries: h.entries });
const checkHead = compileStrict({
  type: 'object', additionalProperties: false, required: ['schemaVersion', 'subjectId', 'segment', 'prior', 'version', 'lastAtUtc', 'entries', 'headHash'],
  properties: {
    schemaVersion: { const: 1 }, subjectId: { type: 'string', pattern: SUBJECT.source }, segment: { type: 'integer', minimum: 1, maximum: 500 },
    prior: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['headHash'], properties: { headHash: { type: 'string', pattern: HEX64.source } } }] },
    version: { type: 'integer', minimum: 1 }, lastAtUtc: { type: 'string', pattern: UTC_ISO_PATTERN },
    entries: { type: 'array', minItems: 1, maxItems: LIMITS.LEDGER_MAX_RECORDS, items: { type: 'object', additionalProperties: false, required: ['recordId', 'contentHash'], properties: { recordId: { type: 'string', pattern: '^rem_[0-9a-f]{32}$' }, contentHash: { type: 'string', pattern: HEX64.source } } } },
    headHash: { type: 'string', pattern: HEX64.source },
  },
});
const sealHead = (b: Omit<HistoryHead, 'headHash'>): HistoryHead => ({ ...b, headHash: contentHashOf(headBody(b)) });
function parseHead(raw: string, subjectId: string): HistoryHead | null {
  let parsed: unknown; try { parsed = JSON.parse(raw); } catch { return null; }
  if (checkHead(parsed).length > 0) return null;
  const h = parsed as HistoryHead;
  return h.subjectId === subjectId && h.headHash === contentHashOf(headBody(h)) && (h.segment > 1) === (h.prior !== null) ? h : null;
}

/** `records` are the PRESENT records in chain order across segments; `expired` counts leading records whose cells are gone (retention TTL), attested by the heads but unreadable. */
export interface History { head: HistoryHead | null; cellVersion: number | null; records: GovernanceRecord[]; expired: number; segments: number }
export type HistoryCode = 'HISTORY_HEAD_INVALID' | 'HISTORY_RECORD_MISSING' | 'HISTORY_RECORD_INVALID' | 'HISTORY_LINEAGE_INVALID' | 'HISTORY_SUBJECT_INVALID';
export type HistoryLoad = { status: 'OK'; history: History } | { status: 'INVALID'; code: HistoryCode };

/**
 * Load and fully re-verify (head hashes and segment pointers, every record's hash and payload, subject binding, sequence, linear lineage: no fork, no dangling pointer, no time regression). Fails closed.
 * Retention: a LEADING run of expired record cells (365-day TTL) is reported as `expired`, not as damage; a gap after a present record is damage.
 */
export async function loadHistory(store: GovernanceStore, subjectId: string): Promise<HistoryLoad> {
  if (typeof subjectId !== 'string' || !SUBJECT.test(subjectId)) return { status: 'INVALID', code: 'HISTORY_SUBJECT_INVALID' };
  const cell = await store.get(historyHeadKey(subjectId));
  if (!cell) return { status: 'OK', history: { head: null, cellVersion: null, records: [], expired: 0, segments: 0 } };
  const head = parseHead(cell.value, subjectId); if (!head) return { status: 'INVALID', code: 'HISTORY_HEAD_INVALID' };
  const heads: HistoryHead[] = [head];
  for (let h = head; h.prior !== null;) {   // walk the segment pointers back; an expired archive ends the walk (its records are part of `expired` below)
    const c = await store.get(segmentKey(subjectId, h.segment - 1)); if (!c) break;
    const ph = parseHead(c.value, subjectId); if (!ph || ph.headHash !== h.prior.headHash || ph.segment !== h.segment - 1) return { status: 'INVALID', code: 'HISTORY_HEAD_INVALID' };
    heads.unshift(ph); h = ph;
  }
  const records: GovernanceRecord[] = []; let expired = 0; let gap = heads[0].segment > 1 ? 1 : 0;   // an expired archive means an unknown number of leading records are gone
  let prevSeq = 0;
  for (const hd of heads) for (const e of hd.entries) {
    const rc = await store.get(recordKey('REMEDIATION', e.recordId));
    if (!rc) { if (records.length > 0) return { status: 'INVALID', code: 'HISTORY_RECORD_MISSING' }; expired++; gap = 1; continue; }
    let raw: unknown; try { raw = JSON.parse(rc.value); } catch { return { status: 'INVALID', code: 'HISTORY_RECORD_INVALID' }; }
    const v = validateGovernanceRecord(raw, opts);
    const p = v.ok ? (v.value.payload as unknown as LinkEventPayload) : null;
    if (!v.ok || v.value.recordId !== e.recordId || v.value.contentHash !== e.contentHash || v.value.kind !== 'REMEDIATION' || !p || p.payloadType !== LINK_EVENT_TYPE || p.subjectId !== subjectId || p.eventId !== e.recordId) return { status: 'INVALID', code: 'HISTORY_RECORD_INVALID' };
    if (records.length === 0 ? (gap === 0 ? p.sequence !== 1 : p.sequence <= expired) : p.sequence !== prevSeq + 1) return { status: 'INVALID', code: 'HISTORY_RECORD_INVALID' };
    const last = records[records.length - 1];
    if (last ? !v.value.supersedes || v.value.supersedes.recordId !== last.recordId || v.value.supersedes.contentHash !== last.contentHash || (parseUtcIso(v.value.createdAtUtc) as number) < (parseUtcIso(last.createdAtUtc) as number) : gap === 0 && v.value.supersedes !== null) return { status: 'INVALID', code: 'HISTORY_LINEAGE_INVALID' };
    prevSeq = p.sequence; records.push(v.value);
  }
  return { status: 'OK', history: { head, cellVersion: cell.version, records, expired, segments: head.segment } };
}

/** The current head and its last record only (what an append needs): head hash and last record are verified; the full chain is verified by `loadHistory`. */
async function readTail(store: GovernanceStore, subjectId: string): Promise<{ status: 'OK'; head: HistoryHead | null; cellVersion: number | null; last: GovernanceRecord | null; lastSeq: number } | { status: 'INVALID'; code: HistoryCode }> {
  const cell = await store.get(historyHeadKey(subjectId));
  if (!cell) return { status: 'OK', head: null, cellVersion: null, last: null, lastSeq: 0 };
  const head = parseHead(cell.value, subjectId); if (!head) return { status: 'INVALID', code: 'HISTORY_HEAD_INVALID' };
  const e = head.entries[head.entries.length - 1]; const rc = await store.get(recordKey('REMEDIATION', e.recordId));
  if (!rc) return { status: 'INVALID', code: 'HISTORY_RECORD_MISSING' };
  let raw: unknown; try { raw = JSON.parse(rc.value); } catch { return { status: 'INVALID', code: 'HISTORY_RECORD_INVALID' }; }
  const v = validateGovernanceRecord(raw, opts); const p = v.ok ? (v.value.payload as unknown as LinkEventPayload) : null;
  if (!v.ok || v.value.recordId !== e.recordId || v.value.contentHash !== e.contentHash || !p || p.payloadType !== LINK_EVENT_TYPE || p.subjectId !== subjectId) return { status: 'INVALID', code: 'HISTORY_RECORD_INVALID' };
  return { status: 'OK', head, cellVersion: cell.version, last: v.value, lastSeq: p.sequence };
}

/** The authoritative state an event belongs to, with the evidence of the item through which it is being anchored. */
export interface HistorySubject { subjectId: string; /** Reference only (the acting campaign item). */ reviewItemId: string; findingId: string; projectId: string; observedIn: { snapshotId: string; contentHash: string } }
export interface Spec { event: LinkEventKind; issueId: string; source: LinkEventPayload['source']; confidence: LinkEventPayload['confidence']; signals: string[]; humanAction: boolean; observationHash: string | null; discriminator: string; atMs: number | null; actor: ActorRef; authority: LinkEventPayload['authority']; policy: string | null }
const SIGNAL = /^[A-Z][A-Z0-9_]{2,59}$/;
/** Idempotency key: the same material event (subject, kind, issue, discriminator) is always the same key, hence the same record id, in whichever campaign it is seen. */
export const eventKey = (subjectId: string, event: LinkEventKind, issueId: string, discriminator: string): string => `rlh.${sha256Hex(canonicalJson({ subjectId, event, issueId, discriminator })).slice(0, 40)}`;
export const eventRecordId = (subjectId: string, s: Pick<Spec, 'event' | 'issueId' | 'discriminator'>): string => deriveRecordId('REMEDIATION', eventKey(subjectId, s.event, s.issueId, s.discriminator));
export const STRONG_POLICY_LABEL = `ctx-policy:strongMin${CONTEXT_POLICY.strongMinScore}:families${CONTEXT_POLICY.minEvidenceFamiliesForStrong}`;

/** A rejection stores its idempotency key, not its actor: the rejecting actor of THIS operation is passed in (taken from the sealed context by the caller). */
export interface DeriveHint { rejectedBy?: { idempotencyKey: string; actor: ActorRef } }
/** The material events the operational ledger currently proves (pure). A confirmation is attributed to the stored pseudonym; a rejection to the hinted actor or, absent that, to nobody. */
export function deriveEvents(ledger: LinkLedger, hint: DeriveHint = {}): Spec[] {
  const out: Spec[] = [];
  for (const l of ledger.links) {
    const human = l.source === 'HUMAN_CONFIRMED';
    const a = human && l.confirmedByRef ? parseActorRef({ kind: 'PSEUDONYM', ref: l.confirmedByRef }) : null;
    out.push({ event: 'LINKED', issueId: l.issueId, source: l.source, confidence: l.confidenceAtLink, signals: [...new Set((l.signals ?? []).filter(s => SIGNAL.test(s)))].sort(), humanAction: human, observationHash: null, discriminator: l.idempotencyKey ?? String(l.linkedAtMs), atMs: l.linkedAtMs, actor: a && a.ok ? a.value : human ? NO_ACTOR : SYSTEM_JOB_ACTOR,
      authority: l.source === 'EXPLICIT' ? 'EXPLICIT_MARKER' : l.source === 'AUTO_STRONG' ? 'STRONG_MATCH_POLICY' : 'HUMAN_CONFIRMATION', policy: l.source === 'AUTO_STRONG' ? STRONG_POLICY_LABEL : null });
    if (l.retired && l.retiredReason?.startsWith('REJECTED:')) {
      const key = l.retiredReason.slice(9);
      out.push({ event: 'LINK_REJECTED', issueId: l.issueId, source: null, confidence: null, signals: [], humanAction: true, observationHash: null, discriminator: key, atMs: typeof l.retiredAtMs === 'number' ? l.retiredAtMs : null, actor: hint.rejectedBy && hint.rejectedBy.idempotencyKey === key ? hint.rejectedBy.actor : NO_ACTOR, authority: 'HUMAN_REJECTION', policy: null });
    }
  }
  for (const e of ledger.events) if (e.kind === 'RECURRED') out.push({ event: 'RECURRED', issueId: e.issueId, source: null, confidence: null, signals: [], humanAction: false, observationHash: e.evidenceHash, discriminator: e.evidenceHash, atMs: e.atMs, actor: SYSTEM_JOB_ACTOR, authority: 'RECURRENCE_OBSERVATION', policy: null });
  return out;
}

/** Binds a person's pseudonym to a record before it is written: creates (or re-reads) the erasable actor link and returns the secret nonce, or null when it cannot be bound. */
export interface Attestor { bind(recordId: string, actor: ActorRef): Promise<string | null> }
export interface AppendDeps { attest?: Attestor; /** false = DE-01/DE-17 identity persistence is OFF: human actions are recorded NOT_PERSISTED and no identity is stored. Default true. */ identityPersisted?: boolean; hint?: DeriveHint }
export type PlanResult =
  | { status: 'NOTHING'; appended: 0; remaining: 0 }
  | { status: 'PLAN'; writes: StoreWrite[]; appended: number; remaining: number }
  | { status: 'REFUSED' | 'INVALID'; code: string; appended: 0; remaining: 0 };

/**
 * Plan the writes that anchor every derived event not yet anchored, ordered by (actual time, event id), at most `maxWrites` operations (records + head + one archive slot).
 * `ledgers` are every state whose events must survive (the previous AND the next ledger of a save, so a link trimmed by the bound is still anchored). Pure over reads: nothing is written here.
 */
export async function planAppend(store: GovernanceStore, subject: HistorySubject, ledgers: readonly LinkLedger[], nowMs: number, deps: AppendDeps = {}, maxWrites: number = TX_MAX_OPS): Promise<PlanResult> {
  const bad = (code: string): PlanResult => ({ status: 'REFUSED', code, appended: 0, remaining: 0 });
  if (!subject || !SUBJECT.test(subject.subjectId) || !ITEM.test(subject.reviewItemId) || ledgers.some(l => !l || l.findingId !== subject.findingId || l.projectId !== subject.projectId)) return bad('HISTORY_LEDGER_ITEM_MISMATCH');
  const byId = new Map<string, Spec>();
  for (const l of ledgers) for (const s of deriveEvents(l, deps.hint)) { const id = eventRecordId(subject.subjectId, s); const o = byId.get(id); if (!o || (o.actor.kind === 'NONE' && s.actor.kind === 'PSEUDONYM')) byId.set(id, s); }
  if (byId.size === 0) return { status: 'NOTHING', appended: 0, remaining: 0 };
  if (!subject.observedIn || typeof subject.observedIn.snapshotId !== 'string' || typeof subject.observedIn.contentHash !== 'string') return bad('HISTORY_EVIDENCE_REF_MISSING');
  const tail = await readTail(store, subject.subjectId);
  if (tail.status === 'INVALID') return { status: 'INVALID', code: tail.code, appended: 0, remaining: 0 };
  const inHead = new Set((tail.head?.entries ?? []).map(e => e.recordId));
  const missing: Array<{ id: string; s: Spec }> = [];
  for (const [id, s] of byId) if (!inHead.has(id) && !(tail.head && tail.head.segment > 1 && (await store.get(recordKey('REMEDIATION', id))))) missing.push({ id, s });   // an event already anchored in an ARCHIVED segment is found by its record cell
  if (missing.length === 0) return { status: 'NOTHING', appended: 0, remaining: 0 };
  missing.sort((a, b) => ((a.s.atMs ?? Number.MAX_SAFE_INTEGER) - (b.s.atMs ?? Number.MAX_SAFE_INTEGER)) || (a.id < b.id ? -1 : 1));
  const cap = Math.max(1, maxWrites - 2);
  const batch = missing.slice(0, cap);
  let prevMs = tail.last ? (parseUtcIso(tail.last.createdAtUtc) as number) : 0;
  let prev: GovernanceRecord | null = tail.last; let seq = tail.lastSeq;
  const added: GovernanceRecord[] = [];
  for (const { id, s } of batch) {
    let actor: ActorRef = s.actor; let attribution: LinkEventPayload['attribution'] = s.humanAction ? 'NOT_RECORDED' : 'SYSTEM'; let commitment: string | null = null;
    if (s.humanAction) {
      if (deps.identityPersisted === false) { actor = NO_ACTOR; attribution = 'NOT_PERSISTED'; }
      else if (s.actor.kind === 'PSEUDONYM') {
        const nonce = deps.attest ? await deps.attest.bind(id, s.actor) : null;
        if (nonce !== null && s.actor.ref !== null) { commitment = commitmentOf({ recordId: id, actorRef: s.actor.ref, nonce }); attribution = 'ATTRIBUTED'; }
        else if (deps.attest) return bad('HISTORY_ATTRIBUTION_BIND_FAILED');   // an actor was supplied and cannot be bound: fail closed, nothing written
        else actor = NO_ACTOR;   // no way to bind (system pump, legacy state): never keep an unbound pseudonym
      } else actor = NO_ACTOR;
    }
    prevMs = Math.max(prevMs, s.atMs ?? nowMs, 0); seq += 1;
    const payload: LinkEventPayload = { payloadType: LINK_EVENT_TYPE, payloadVersion: 2, sequence: seq, subjectId: subject.subjectId, reviewItemId: subject.reviewItemId, findingId: subject.findingId, projectId: subject.projectId, eventId: id, eventAtUtc: s.atMs === null ? null : new Date(s.atMs).toISOString(), authority: s.authority, policy: s.policy, attribution, attributionCommitment: commitment, event: s.event, issueId: s.issueId, source: s.source, confidence: s.confidence, signals: s.signals, humanAction: s.humanAction, evidence: { snapshotId: subject.observedIn.snapshotId, contentHash: subject.observedIn.contentHash }, observationHash: s.observationHash };
    const r = createGovernanceRecord({ kind: 'REMEDIATION', idempotencyKey: eventKey(subject.subjectId, s.event, s.issueId, s.discriminator), createdAtUtc: new Date(prevMs).toISOString(), actor, payload: payload as unknown as Record<string, unknown>, supersedes: prev ? { recordId: prev.recordId, contentHash: prev.contentHash } : null }, opts);
    if (!r.ok) return bad(r.errors[0] ?? 'HISTORY_RECORD_REFUSED');
    if (r.value.recordId !== id) return bad('HISTORY_EVENT_ID_MISMATCH');
    added.push(r.value); prev = r.value;
  }
  const entry = (r: GovernanceRecord) => ({ recordId: r.recordId, contentHash: r.contentHash });
  const writes: StoreWrite[] = added.map(r => ({ key: recordKey('REMEDIATION', r.recordId), expectVersion: null, value: canonicalJson(r) }));
  const room = LIMITS.LEDGER_MAX_RECORDS - (tail.head?.entries.length ?? 0);
  const mkHead = (b: Omit<HistoryHead, 'headHash'>): string => canonicalJson(sealHead(b));
  let curHead: HistoryHead;
  if (tail.head && room < added.length) {
    // CONTINUATION: fill the current segment, archive it unchanged-in-content, and start the next segment whose first record supersedes the last of the archived one
    const fill = added.slice(0, Math.max(0, room)); const rest = added.slice(Math.max(0, room));
    const closed = fill.length === 0 ? tail.head : sealHead({ schemaVersion: 1, subjectId: subject.subjectId, segment: tail.head.segment, prior: tail.head.prior, version: tail.head.version + 1, lastAtUtc: fill[fill.length - 1].createdAtUtc, entries: [...tail.head.entries, ...fill.map(entry)] });
    writes.push({ key: segmentKey(subject.subjectId, closed.segment), expectVersion: null, value: canonicalJson(closed) });
    curHead = sealHead({ schemaVersion: 1, subjectId: subject.subjectId, segment: closed.segment + 1, prior: { headHash: closed.headHash }, version: closed.version + 1, lastAtUtc: rest[rest.length - 1].createdAtUtc, entries: rest.map(entry) });
  } else {
    curHead = sealHead({ schemaVersion: 1, subjectId: subject.subjectId, segment: tail.head?.segment ?? 1, prior: tail.head?.prior ?? null, version: (tail.head?.version ?? 0) + 1, lastAtUtc: added[added.length - 1].createdAtUtc, entries: [...(tail.head?.entries ?? []), ...added.map(entry)] });
  }
  const headValue = canonicalJson(curHead);
  if (byteLength(headValue) > KVS_VALUE_BUDGET_BYTES) return bad('HISTORY_HEAD_TOO_LARGE');
  writes.push({ key: historyHeadKey(subject.subjectId), expectVersion: tail.cellVersion, value: headValue });
  return { status: 'PLAN', writes, appended: added.length, remaining: missing.length - added.length };
}

export type ReconcileResult = { status: 'UNCHANGED'; appended: 0; remaining: 0 } | { status: 'APPENDED'; appended: number; remaining: number } | { status: 'CONFLICT' | 'REFUSED' | 'INVALID'; code: string; appended: 0; remaining: number };
/**
 * Standalone anchoring (system pump, tests, repair): plan + ONE conditional transaction. Never writes when nothing is missing. At most 23 events per call; `remaining` says how many
 * are still pending (the next call continues). A concurrent writer makes it CONFLICT with nothing applied.
 */
export async function reconcileHistory(store: GovernanceStore, subject: HistorySubject, ledger: LinkLedger, nowMs: number, deps: AppendDeps = {}): Promise<ReconcileResult> {
  const plan = await planAppend(store, subject, [ledger], nowMs, deps);
  if (plan.status === 'NOTHING') return { status: 'UNCHANGED', appended: 0, remaining: 0 };
  if (plan.status !== 'PLAN') return { status: plan.status, code: plan.code, appended: 0, remaining: 0 };
  const t = await store.transact(plan.writes);
  return t.status === 'COMMITTED' ? { status: 'APPENDED', appended: plan.appended, remaining: plan.remaining } : { status: 'CONFLICT', code: 'HISTORY_VERSION_CONFLICT', appended: 0, remaining: plan.appended + plan.remaining };
}

export type AttributionState = 'ATTRIBUTED' | 'ATTRIBUTION_ERASED' | 'ATTRIBUTION_MISMATCH' | 'ATTRIBUTION_LINK_MISSING' | 'ATTRIBUTION_UNVERIFIED' | 'NOT_PERSISTED' | 'NOT_RECORDED' | 'SYSTEM';
/**
 * LEGACY (v1, unbound) structural check; production readers use verifyAttributionBound, which treats a v1-only link as UNVERIFIED. Verify the attribution of one event SEPARATELY from the chain (the content hash excludes the actor). PROVES: the pseudonym on the record is the one the commitment in the hashed payload
 * was made for (a swapped actor, or a swapped link, fails). DOES NOT PROVE: that the pseudonym is a particular person (the pseudonym derivation is the identity layer's), nor that the
 * server-side authority was sound; after erasure it proves nothing about the person, by design (ATTRIBUTION_ERASED).
 */
export function verifyAttribution(rec: GovernanceRecord, link: unknown): AttributionState {
  const p = rec.payload as unknown as LinkEventPayload;
  if (p.attribution !== 'ATTRIBUTED') return p.attribution;
  if (rec.actor.kind !== 'PSEUDONYM') return 'ATTRIBUTION_ERASED';
  const l: ActorLink | null = link === null || link === undefined ? null : validateActorLink(link);
  if (!l) return link === null || link === undefined ? 'ATTRIBUTION_LINK_MISSING' : 'ATTRIBUTION_MISMATCH';
  return l.recordId === rec.recordId && l.actorRef === rec.actor.ref && commitmentOf(l) === p.attributionCommitment ? 'ATTRIBUTED' : 'ATTRIBUTION_MISMATCH';
}

/** R76 PRIV3 (C6.3): the BOUND attribution ports of a reader: the installation scope, the bound-link cell of a record, and the subject binding key (null = unavailable). */
export interface BoundAttributionPort { readonly scopeDigest: string; getBound(recordId: string): Promise<unknown>; keyFor(actorRef: string): Promise<Uint8Array | null> }
/**
 * DUAL-READ verification. A BOUND link (mac over installation, record id, content hash, purpose) that verifies is the only way to ATTRIBUTED. An old v1 link without a bound link is read as
 * ATTRIBUTION_UNVERIFIED (the pseudonym is structurally consistent but nothing binds it: never authority); a bound link that fails is UNVERIFIED / MISMATCH, never silently trusted by falling back to v1.
 * Pending migration is therefore visible to a reader as UNVERIFIED, not as success.
 */
export async function verifyAttributionBound(rec: GovernanceRecord, v1Link: unknown, bound: BoundAttributionPort): Promise<AttributionState> {
  const p = rec.payload as unknown as LinkEventPayload;
  if (p.attribution !== 'ATTRIBUTED') return p.attribution;
  if (rec.actor.kind !== 'PSEUDONYM') return 'ATTRIBUTION_ERASED';
  const cell = await bound.getBound(rec.recordId);
  if (cell !== null && cell !== undefined) {
    const stored = cell as { actorRef?: unknown };
    const key = typeof stored.actorRef === 'string' ? await bound.keyFor(stored.actorRef).catch(() => 'KEY_STORE_ERROR' as const) : null;
    if (key === 'KEY_STORE_ERROR') return 'ATTRIBUTION_UNVERIFIED';   // a key store that threw is unverifiable, not a mismatch
    const vd = verifyBoundAttribution(histCtx(bound.scopeDigest, rec.recordId), rec.contentHash, p.attributionCommitment as string, cell, key);
    if (vd.state === 'ATTRIBUTED') return rec.actor.ref === vd.actorRef ? 'ATTRIBUTED' : 'ATTRIBUTION_MISMATCH';   // the envelope actor must be the linked person
    return vd.state === 'ATTRIBUTION_LINK_MISSING' ? 'ATTRIBUTION_UNVERIFIED' : vd.state;
  }
  if (v1Link === null || v1Link === undefined) return 'ATTRIBUTION_LINK_MISSING';
  const l = validateActorLink(v1Link); if (!l) return 'ATTRIBUTION_MISMATCH';
  return l.recordId === rec.recordId && l.actorRef === rec.actor.ref && commitmentOf(l) === p.attributionCommitment ? V1_LEGACY_VERDICT.state as 'ATTRIBUTION_UNVERIFIED' : 'ATTRIBUTION_MISMATCH';
}

export type HistoryState = 'ANCHORED' | 'PENDING' | 'FAILED' | 'INCOMPLETE';
export interface HistoryStatus { state: HistoryState; anchored: number; pending: number; expired: number; segments: number; code: string | null }
/** Internal status of a subject: FAILED (chain unreadable or tampered: code), PENDING (derivable events not yet anchored), INCOMPLETE (anchored, but leading records expired by retention), else ANCHORED. */
export async function historyStatus(store: GovernanceStore, subjectId: string, ledger: LinkLedger | null): Promise<HistoryStatus> {
  const l = await loadHistory(store, subjectId);
  if (l.status === 'INVALID') return { state: 'FAILED', anchored: 0, pending: 0, expired: 0, segments: 0, code: l.code };
  const have = new Set([...l.history.head?.entries.map(e => e.recordId) ?? []]);
  let pending = 0;
  if (ledger) for (const s of deriveEvents(ledger)) if (!have.has(eventRecordId(subjectId, s)) && !(l.history.segments > 1 && (await store.get(recordKey('REMEDIATION', eventRecordId(subjectId, s)))))) pending++;
  const anchored = l.history.records.length;
  return { state: pending > 0 ? 'PENDING' : l.history.expired > 0 ? 'INCOMPLETE' : 'ANCHORED', anchored, pending, expired: l.history.expired, segments: l.history.segments, code: null };
}

export interface HistoryEventView { eventId: string; sequence: number; event: LinkEventKind; issueId: string; eventAtUtc: string | null; anchoredAtUtc: string; authority: LinkEventPayload['authority']; policy: string | null; evidence: LinkEventPayload['evidence']; reviewItemId: string; attribution: AttributionState }
/** The history in TRUE order: (actual event time, event id); an event of unknown time sorts last. Reconciliation time is never an event time. */
export async function readHistory(store: GovernanceStore, subjectId: string, links: { get(recordId: string): Promise<unknown> }, bound?: BoundAttributionPort): Promise<{ status: 'OK'; expired: number; events: HistoryEventView[] } | { status: 'INVALID'; code: HistoryCode }> {
  const l = await loadHistory(store, subjectId); if (l.status === 'INVALID') return l;
  const events: HistoryEventView[] = [];
  for (const r of l.history.records) { const p = r.payload as unknown as LinkEventPayload; events.push({ eventId: p.eventId, sequence: p.sequence, event: p.event, issueId: p.issueId, eventAtUtc: p.eventAtUtc, anchoredAtUtc: r.createdAtUtc, authority: p.authority, policy: p.policy, evidence: p.evidence, reviewItemId: p.reviewItemId, attribution: bound ? await verifyAttributionBound(r, p.attribution === 'ATTRIBUTED' && r.actor.kind === 'PSEUDONYM' ? await links.get(r.recordId) : null, bound) : verifyAttribution(r, p.attribution === 'ATTRIBUTED' && r.actor.kind === 'PSEUDONYM' ? await links.get(r.recordId) : null) }); }
  events.sort((a, b) => ((a.eventAtUtc ?? '￿') < (b.eventAtUtc ?? '￿') ? -1 : (a.eventAtUtc ?? '￿') > (b.eventAtUtc ?? '￿') ? 1 : a.eventId < b.eventId ? -1 : 1));
  return { status: 'OK', expired: l.history.expired, events };
}
