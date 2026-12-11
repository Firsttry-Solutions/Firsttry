/**
 * R75 evidence pack: AUTHORISED remediation-history subset (pure given its ports; no I/O of its own, no clock).
 *
 * The pack never contains the complete internal history. It contains a REDACTED_SUBSET with its own integrity representation (`contentSha256` over exactly what it
 * carries) and typed, counted gaps for everything it leaves out. Authority is the EXPORTER'S CURRENT authority, decided here through injected fresh decisions
 * (never cached, never read from a stored artifact), not the authority at any earlier generation.
 *
 * Disclosure design (why): the history stores Jira issue ids, and an issue id is itself restricted information (it identifies a task the exporter may not be
 * allowed to see). So the export carries, per event: type, time, source class, authority class (HUMAN_ACTION or AUTOMATIC), the evidence reference (snapshot id + hash),
 * and a stable PSEUDONYMOUS issue reference = keyed hash (per-install secret, scoped to the run) of the issue id. Readers can see that two events concern the same task
 * (linkage and recurrence stay auditable) but cannot recover or guess the id (the secret never leaves the installation). Without that secret (the per-install secret provider is not built yet) the reference is a pack-local ordinal ("Issue 3", by first appearance): same linkage inside the pack, no hash of the id at all, unlinkable across packs. The real issue id is added to an event only
 * when `canReadIssue` (a FRESH, viewer-authorised Jira read supplied by the caller; this module never reads Jira and the app is never the reader) says yes.
 * Source record ids and content hashes are NOT exported: issue ids are small integers, so a hash that covers one is guessable. The link to the internal chain is a keyed head
 * reference (`sourceHeadRef`) that only the installation can recompute.
 * Actors are pack-local labels (the pack's labeler) or a state; the pseudonym of a person never leaves.
 */
import { HEX64, contentHashOf, isJsonSafe } from '../canonical';
import type { ActorRef } from '../actorRef';
import type { AuthDecision, Capability } from '../sharedContracts';
import type { ProjectVisibility } from '../briefing/ports';
import type { LinkEventKind } from '../decisions/linkEventPayload';

export const HISTORY_EXPORT_SCHEMA = 'firsttry-remediation-history/1';
export const HISTORY_LIMITATION_ID = 'REMEDIATION_HISTORY_REDACTED_SUBSET';
export const MAX_HISTORY_EVENTS = 5_000;
export const MAX_ISSUE_READ_CHECKS = 100;
export const HISTORY_STATEMENT = 'REDACTED_SUBSET of the remediation history, limited to what the exporter was authorised to see when this pack was produced. It is NOT the complete history: the gaps below are counted by type. Issue identifiers are replaced by a pseudonymous reference unless the exporter was individually authorised to read that issue.';
export const GAP_CODES = Object.freeze(['DELETED', 'EXPIRED_RETENTION', 'ISSUE_ID_WITHHELD', 'OMITTED_NOT_AUTHORISED', 'OMITTED_PROJECT_NOT_VISIBLE', 'OMITTED_SIZE_LIMIT', 'PENDING_NOT_ANCHORED', 'UNAVAILABLE'] as const);
export type GapCode = typeof GAP_CODES[number];
const ID_PART = /^[A-Za-z0-9_.-]{1,64}$/;
const REF = /^(ir1_[0-9a-f]{24}|Issue [1-9][0-9]{0,4})$/;
const HEAD_REF = /^hr1_[0-9a-f]{32}$/;
const ISSUE_ID = /^[0-9]{1,18}$/;

/** Keyed hash under the per-installation secret (same shape as ActorHmac). */
export interface KeyedHash { hmacSha256Hex(message: string): string }
export interface EventView { sequence: number; atUtc: string; event: LinkEventKind; source: string | null; confidence: string | null; humanAction: boolean; actor: ActorRef; issueId: string; evidence: { snapshotId: string; contentHash: string }; observationHash: string | null }
export type SourceItemState = 'OK' | 'EXPIRED' | 'DELETED' | 'UNAVAILABLE' | 'OMITTED_SIZE';
export interface HistorySourceItem { reviewItemId: string; findingId: string; /** null: not known (an unreadable history). */ projectId: string | null; state: SourceItemState; /** Events known to exist (head entry count); null when unknown. */ eventCount: number | null; headHash: string | null; events: readonly EventView[]; /** Events the operational ledger proves that are not anchored yet. */ pending: number }
export type HistorySourceLoad = { status: 'OK'; items: readonly HistorySourceItem[] } | { status: 'UNAVAILABLE' };
/** The ONLY thing this module needs from the history store. `maxEvents` bounds how many events the adapter may load (the rest come back as OMITTED_SIZE). */
export interface RemediationHistoryReadPort { load(maxEvents: number): Promise<HistorySourceLoad> }

/** Fresh decisions about the CURRENT exporter. Every call must be a new decision. */
export interface ExporterAuthority {
  authorize(capability: Capability): Promise<AuthDecision> | AuthDecision;
  /** Project visibility of this exporter; absent: only an administrator (VIEW_EVIDENCE) sees project-bearing items. */
  readonly projects?: ProjectVisibility;
  /** Fresh viewer-authorised read of one issue (api.asUser). Absent: issue ids are never disclosed. */
  canReadIssue?(issueId: string): Promise<boolean>;
}
export interface HistoryExportDeps {
  readonly port: RemediationHistoryReadPort; readonly authority: ExporterAuthority; readonly keyed: KeyedHash | null; readonly runId: string;
  /** R76: separate key for the source-head reference (purpose separation: a different subkey from `keyed`). Absent: `keyed` is used (R75 behaviour). */
  readonly keyedHead?: KeyedHash | null;
  /** R76: delegated (non-administrator) export. Default (absent/false) = ADMINISTRATOR ONLY: a non-administrator exporter is DENIED here even if the central decision allowed EXPORT_EVIDENCE (defence in depth). See exportDelegation.ts. */
  readonly delegation?: boolean;
}

export interface InputEvent { sequence: number; atUtc: string; event: LinkEventKind; source: string | null; confidence: string | null; humanAction: boolean; actor: ActorRef; issueRef: string; issueId: string | null; evidence: { snapshotId: string; contentHash: string }; observationHash: string | null }
export interface InputItem { reviewItemId: string; findingId: string; projectId: string; sourceHeadRef: string | null; events: InputEvent[] }
export interface RemediationHistoryInput {
  authority: { decision: 'ALLOW' | 'DENIED'; audience: 'ADMINISTRATOR' | 'PROJECT_SCOPED' | 'NONE'; issueIdsDisclosed: boolean };
  pseudonymMode: 'KEYED_HASH' | 'PACK_LOCAL_ORDINAL'; sourceSetRef: string | null; sourceItemCount: number | null;
  items: InputItem[]; gaps: Record<GapCode, { items: number | null; events: number | null }>;
}
const emptyGaps = (): RemediationHistoryInput['gaps'] => Object.fromEntries(GAP_CODES.map(c => [c, { items: 0, events: 0 }])) as RemediationHistoryInput['gaps'];
/** R76: a delegated exporter learns NOTHING countable about what it may not see: every gap is UNKNOWN (null), constant regardless of what exists. */
const neutralGaps = (): RemediationHistoryInput['gaps'] => Object.fromEntries(GAP_CODES.map(c => [c, { items: null, events: null }])) as RemediationHistoryInput['gaps'];
const allowed = async (a: ExporterAuthority, c: Capability): Promise<boolean> => { try { const d = await a.authorize(c); return !!d && d.allow === true && d.capability === c; } catch { return false; } };

/** Decide, now, what this exporter may see, and reduce the source to exactly that. Reads nothing when the exporter is not authorised. */
export async function assembleHistoryInput(deps: HistoryExportDeps): Promise<RemediationHistoryInput> {
  const gaps = emptyGaps();
  if (!(await allowed(deps.authority, 'EXPORT_EVIDENCE'))) {
    for (const k of ['OMITTED_NOT_AUTHORISED'] as const) gaps[k] = { items: null, events: null };      // unknown, never zero
    return { authority: { decision: 'DENIED', audience: 'NONE', issueIdsDisclosed: false }, pseudonymMode: 'PACK_LOCAL_ORDINAL', sourceSetRef: null, sourceItemCount: null, items: [], gaps };
  }
  const admin = await allowed(deps.authority, 'VIEW_EVIDENCE');
  if (!admin && deps.delegation !== true) {
    gaps.OMITTED_NOT_AUTHORISED = { items: null, events: null };
    return { authority: { decision: 'DENIED', audience: 'NONE', issueIdsDisclosed: false }, pseudonymMode: 'PACK_LOCAL_ORDINAL', sourceSetRef: null, sourceItemCount: null, items: [], gaps };
  }
  const load = await deps.port.load(MAX_HISTORY_EVENTS);
  if (load.status !== 'OK') { gaps.UNAVAILABLE = { items: null, events: null }; return { authority: { decision: 'ALLOW', audience: admin ? 'ADMINISTRATOR' : 'PROJECT_SCOPED', issueIdsDisclosed: false }, pseudonymMode: deps.keyed ? 'KEYED_HASH' : 'PACK_LOCAL_ORDINAL', sourceSetRef: null, sourceItemCount: null, items: [], gaps: admin ? gaps : neutralGaps() }; }
  const visible = new Map<string, boolean>();
  const canProject = async (p: string): Promise<boolean> => {
    if (admin) return true; if (!deps.authority.projects) return false;
    if (!visible.has(p)) { let ok = false; try { ok = (await deps.authority.projects.visible(p)) === true; } catch { ok = false; } visible.set(p, ok); }
    return visible.get(p) as boolean;
  };
  const headKey = deps.keyedHead === undefined ? deps.keyed : deps.keyedHead;
  const headRef = (it: HistorySourceItem): string | null => (admin && headKey && it.headHash ? `hr1_${headKey.hmacSha256Hex(`ft-remhist-head:v1:${deps.runId}:${it.reviewItemId}:${it.headHash}`).slice(0, 32)}` : null);
  const ordinal = new Map<string, string>();   // fallback without an installation secret: pack-local labels by first appearance in time order (linkage inside this pack only)
  const issueRef = (id: string): string => (deps.keyed ? `ir1_${deps.keyed.hmacSha256Hex(`ft-remhist-issue:v1:${deps.runId}:${id}`).slice(0, 24)}` : (ordinal.get(id) as string));
  const readable = new Map<string, boolean>(); let checks = 0;
  const mayReadIssue = async (id: string): Promise<boolean> => {
    if (typeof deps.authority.canReadIssue !== 'function') return false;
    if (!readable.has(id)) { if (checks >= MAX_ISSUE_READ_CHECKS) return false; checks++; let ok = false; try { ok = (await deps.authority.canReadIssue(id)) === true; } catch { ok = false; } readable.set(id, ok); }
    return readable.get(id) as boolean;
  };
  // Delegated exporter (R76): an event is shown ONLY if THIS viewer may read its issue right now (fresh asUser read); project visibility alone never exposes restricted issue information.
  // Everything else is dropped silently (no count, no gap, no sequence hole, no ordinal hole): sequences are renumbered pack-locally and ordinals are assigned over the kept events only.
  const keptOf = new Map<string, EventView[]>();
  for (const s of load.items) {
    if (s.state !== 'OK' || s.projectId === null) continue;
    if (admin) { keptOf.set(s.reviewItemId, [...s.events]); continue; }
    if (!(await canProject(s.projectId))) continue;
    const k: EventView[] = []; for (const e of s.events) if (await mayReadIssue(e.issueId)) k.push(e);
    keptOf.set(s.reviewItemId, k);
  }
  if (!deps.keyed) {
    const evs: Array<{ at: string; item: string; seq: number; id: string }> = [];
    for (const s of load.items) for (const e of keptOf.get(s.reviewItemId) ?? []) evs.push({ at: e.atUtc, item: s.reviewItemId, seq: e.sequence, id: e.issueId });
    for (const e of evs.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.item < b.item ? -1 : a.item > b.item ? 1 : a.seq - b.seq))) if (!ordinal.has(e.id)) ordinal.set(e.id, `Issue ${ordinal.size + 1}`);
  }
  const items: InputItem[] = []; const refs: string[] = []; let disclosed = false;
  const add = (c: GapCode, events: number | null) => { const g = gaps[c]; g.items = (g.items ?? 0) + 1; g.events = g.events === null || events === null ? null : g.events + events; };
  for (const s of [...load.items].sort((a, b) => (a.reviewItemId < b.reviewItemId ? -1 : 1))) {
    if (!admin) {
      const k = keptOf.get(s.reviewItemId); if (!k || k.length === 0) continue;   // not visible, not OK, or nothing this viewer may read: absent and uncounted
      const events: InputEvent[] = k.map((e, i) => ({ sequence: i + 1, atUtc: e.atUtc, event: e.event, source: e.source, confidence: e.confidence, humanAction: e.humanAction, actor: e.actor, issueRef: issueRef(e.issueId), issueId: e.issueId, evidence: { snapshotId: e.evidence.snapshotId, contentHash: e.evidence.contentHash }, observationHash: null }));
      disclosed = true; items.push({ reviewItemId: s.reviewItemId, findingId: s.findingId, projectId: s.projectId as string, sourceHeadRef: null, events }); continue;
    }
    const hr = headRef(s); if (hr) refs.push(hr);
    if (s.projectId !== null && !(await canProject(s.projectId))) { add('OMITTED_PROJECT_NOT_VISIBLE', s.eventCount === null ? null : s.eventCount + s.pending); continue; }
    if (s.projectId === null && s.state === 'OK') { add('UNAVAILABLE', s.eventCount); continue; }
    if (s.state === 'EXPIRED') { add('EXPIRED_RETENTION', s.eventCount); continue; }
    if (s.state === 'DELETED') { add('DELETED', s.eventCount); continue; }
    if (s.state === 'UNAVAILABLE') { add('UNAVAILABLE', s.eventCount); continue; }
    if (s.state === 'OMITTED_SIZE') { add('OMITTED_SIZE_LIMIT', s.eventCount); continue; }
    if (s.pending > 0) { gaps.PENDING_NOT_ANCHORED.items = (gaps.PENDING_NOT_ANCHORED.items ?? 0) + 1; gaps.PENDING_NOT_ANCHORED.events = (gaps.PENDING_NOT_ANCHORED.events ?? 0) + s.pending; }
    const events: InputEvent[] = [];
    for (const e of s.events) {
      let id: string | null = null;
      if (await mayReadIssue(e.issueId)) { id = e.issueId; disclosed = true; } else gaps.ISSUE_ID_WITHHELD.events = (gaps.ISSUE_ID_WITHHELD.events ?? 0) + 1;
      events.push({ sequence: e.sequence, atUtc: e.atUtc, event: e.event, source: e.source, confidence: e.confidence, humanAction: e.humanAction, actor: e.actor, issueRef: issueRef(e.issueId), issueId: id, evidence: { snapshotId: e.evidence.snapshotId, contentHash: e.evidence.contentHash }, observationHash: e.observationHash });
    }
    items.push({ reviewItemId: s.reviewItemId, findingId: s.findingId, projectId: s.projectId as string, sourceHeadRef: hr, events });
  }
  if (!admin) return { authority: { decision: 'ALLOW', audience: 'PROJECT_SCOPED', issueIdsDisclosed: disclosed }, pseudonymMode: deps.keyed ? 'KEYED_HASH' : 'PACK_LOCAL_ORDINAL', sourceSetRef: null, sourceItemCount: null, items, gaps: neutralGaps() };
  const setRef = deps.keyed && refs.length === load.items.length ? contentHashOf({ k: 'ft-remhist-set', refs: [...refs].sort() }) : null;
  return { authority: { decision: 'ALLOW', audience: admin ? 'ADMINISTRATOR' : 'PROJECT_SCOPED', issueIdsDisclosed: disclosed }, pseudonymMode: deps.keyed ? 'KEYED_HASH' : 'PACK_LOCAL_ORDINAL', sourceSetRef: setRef, sourceItemCount: load.items.length, items, gaps };
}

export type LabelOf = (a: ActorRef) => string | null;
export interface PackRecordRef { list: 'decisions' | 'remediation' | 'verificationOutcomes'; recordId: string; contentHash: string }
const attribution = (e: InputEvent, labelOf: LabelOf): { state: 'LABELLED' | 'SYSTEM' | 'ERASED_OR_UNRECORDED'; label: string | null } => {
  const l = labelOf(e.actor); if (l) return { state: 'LABELLED', label: l };
  return e.actor.kind === 'SYSTEM_JOB' || !e.humanAction ? { state: 'SYSTEM', label: null } : { state: 'ERASED_OR_UNRECORDED', label: null };
};
const digestOf = (s: Record<string, unknown>): string => { const { contentSha256: _omit, ...rest } = s; return contentHashOf(rest); };

/** The section carried in enterprise.json. `packRefs` are the records of the pack's own lists that belong to an item (decisions, remediation, verifications: the corrective decisions and verified corrections). */
export function buildHistorySection(input: RemediationHistoryInput, labelOf: LabelOf, packRefs: (reviewItemId: string) => PackRecordRef[]): Record<string, unknown> {
  const sorted = [...input.items].sort((a, b) => (a.reviewItemId < b.reviewItemId ? -1 : 1));
  const label = new Map(sorted.map((it, i) => [it.reviewItemId, `Item ${i + 1}`]));
  const items = sorted.map(it => ({ item: label.get(it.reviewItemId) as string, findingId: it.findingId, projectId: it.projectId, eventCount: it.events.length, sourceHeadRef: it.sourceHeadRef, packRecordRefs: packRefs(it.reviewItemId).sort((a, b) => (a.list + a.recordId < b.list + b.recordId ? -1 : 1)) }));
  const events = sorted.flatMap(it => it.events.map(e => ({
    item: label.get(it.reviewItemId) as string, sequence: e.sequence, atUtc: e.atUtc, type: e.event, source: e.source, confidence: e.confidence, authorityClass: e.humanAction ? 'HUMAN_ACTION' : 'AUTOMATIC',
    attribution: attribution(e, labelOf), issueRef: e.issueRef, ...(e.issueId !== null ? { issueId: e.issueId } : {}), evidence: { snapshotId: e.evidence.snapshotId, contentHash: e.evidence.contentHash }, observationHash: e.observationHash,
  }))).sort((a, b) => (a.atUtc < b.atUtc ? -1 : a.atUtc > b.atUtc ? 1 : a.item < b.item ? -1 : a.item > b.item ? 1 : a.sequence - b.sequence));
  const body = {
    schema: HISTORY_EXPORT_SCHEMA, completeness: 'REDACTED_SUBSET', claimsComplete: false, statement: HISTORY_STATEMENT,
    authority: { capability: 'EXPORT_EVIDENCE', decision: input.authority.decision, audience: input.authority.audience, issueIdsDisclosed: input.authority.issueIdsDisclosed },
    pseudonyms: { mode: input.pseudonymMode, scope: 'RUN_LOCAL' },
    source: { sourceItemCount: input.sourceItemCount, setRef: input.sourceSetRef },
    items, events, gaps: GAP_CODES.map(c => ({ code: c, items: input.gaps[c].items, events: input.gaps[c].events })), totals: { items: items.length, events: events.length },
  };
  return { ...body, contentSha256: digestOf(body) };
}

const isObj = (v: unknown): v is Record<string, any> => v !== null && typeof v === 'object' && !Array.isArray(v);
const FORBIDDEN_KEYS = /^(issueKey|key|summary|description|title|status|statusName|assignee|reporter|actor|actorRef|recordId|idempotencyKey)$/;
/** Standalone verification of the subset (the offline verifier performs the same checks). Returns the failures; [] = the subset is internally consistent AND declares itself a subset. */
export function verifyHistorySection(s: unknown, packRecords?: ReadonlyMap<string, string>): string[] {
  const bad: string[] = [];
  if (!isObj(s) || s.schema !== HISTORY_EXPORT_SCHEMA || !isJsonSafe(s)) return ['HISTORY_SCHEMA'];
  if (s.completeness !== 'REDACTED_SUBSET' || s.claimsComplete !== false) bad.push('HISTORY_NOT_DECLARED_SUBSET');
  if (typeof s.statement !== 'string' || s.statement !== HISTORY_STATEMENT) bad.push('HISTORY_STATEMENT');
  if (typeof s.contentSha256 !== 'string' || s.contentSha256 !== digestOf(s)) bad.push('HISTORY_DIGEST_MISMATCH');
  if (!isObj(s.authority) || s.authority.capability !== 'EXPORT_EVIDENCE' || !['ALLOW', 'DENIED'].includes(s.authority.decision) || typeof s.authority.issueIdsDisclosed !== 'boolean') bad.push('HISTORY_AUTHORITY');
  const disclosed = isObj(s.authority) && s.authority.issueIdsDisclosed === true;
  if (!Array.isArray(s.gaps) || s.gaps.length !== GAP_CODES.length || s.gaps.some((g: any, i: number) => !isObj(g) || g.code !== GAP_CODES[i] || !(g.items === null || Number.isInteger(g.items) && g.items >= 0) || !(g.events === null || Number.isInteger(g.events) && g.events >= 0))) bad.push('HISTORY_GAPS');
  if (!Array.isArray(s.items) || !Array.isArray(s.events)) return [...bad, 'HISTORY_SHAPE'];
  const counts = new Map<string, number>(); const labels = new Set<string>();
  for (const it of s.items) {
    if (!isObj(it) || typeof it.item !== 'string' || labels.has(it.item) || !ID_PART.test(String(it.findingId)) || !ID_PART.test(String(it.projectId)) || !(it.sourceHeadRef === null || HEAD_REF.test(String(it.sourceHeadRef))) || !Array.isArray(it.packRecordRefs)) { bad.push('HISTORY_ITEM'); continue; }
    labels.add(it.item); counts.set(it.item, 0);
    for (const r of it.packRecordRefs) if (!isObj(r) || !['decisions', 'remediation', 'verificationOutcomes'].includes(r.list) || !HEX64.test(String(r.contentHash)) || (packRecords && packRecords.get(`${r.list}:${r.recordId}`) !== r.contentHash)) bad.push('HISTORY_PACK_REF');
  }
  const scoped = isObj(s.authority) && s.authority.audience === 'PROJECT_SCOPED';
  if (isObj(s.authority) && !['ADMINISTRATOR', 'PROJECT_SCOPED', 'NONE'].includes(s.authority.audience as string)) bad.push('HISTORY_AUTHORITY');
  if (scoped) {   // R76: the delegated subset is constant-shape: nothing countable about what the viewer may not see
    if (Array.isArray(s.gaps) && s.gaps.some((g: any) => isObj(g) && (g.items !== null || g.events !== null))) bad.push('HISTORY_SCOPED_GAP_COUNT');
    if (isObj(s.source) && (s.source.sourceItemCount !== null || s.source.setRef !== null)) bad.push('HISTORY_SCOPED_SOURCE');
    if (s.items.some((it: any) => isObj(it) && it.sourceHeadRef !== null)) bad.push('HISTORY_SCOPED_SOURCE');
    if (s.events.some((e: any) => isObj(e) && (e.observationHash !== null || !('issueId' in e)))) bad.push('HISTORY_SCOPED_EVENT');
  }
  const last = new Map<string, number>(); let prev = '';
  for (const e of s.events) {
    if (!isObj(e) || !labels.has(e.item) || Object.keys(e).some(k => FORBIDDEN_KEYS.test(k))) { bad.push('HISTORY_EVENT'); continue; }
    if (e.sequence !== (last.get(e.item) ?? 0) + 1) bad.push('HISTORY_EVENT_SEQUENCE');
    last.set(e.item, e.sequence); counts.set(e.item, (counts.get(e.item) ?? 0) + 1);
    if (!['LINKED', 'LINK_REJECTED', 'RECURRED'].includes(e.type) || !['HUMAN_ACTION', 'AUTOMATIC'].includes(e.authorityClass) || !isObj(e.attribution) || !REF.test(String(e.issueRef)) || !isObj(e.evidence) || !HEX64.test(String(e.evidence.contentHash))) bad.push('HISTORY_EVENT');
    if ('issueId' in e && (!disclosed || !ISSUE_ID.test(String(e.issueId)))) bad.push('HISTORY_ISSUE_ID_NOT_AUTHORISED');
    if (e.atUtc < prev) bad.push('HISTORY_EVENT_ORDER'); prev = e.atUtc;
  }
  for (const it of s.items) if (isObj(it) && counts.get(it.item) !== it.eventCount) bad.push('HISTORY_COUNT');
  if (!isObj(s.totals) || s.totals.items !== s.items.length || s.totals.events !== s.events.length) bad.push('HISTORY_TOTALS');
  return [...new Set(bad)].sort();
}
