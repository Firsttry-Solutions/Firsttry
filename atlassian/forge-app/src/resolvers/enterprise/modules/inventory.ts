/**
 * inventoryModule (R68 objective 4000, slices 2-5; X01/X02/X05/X06). Administrator-only reads of what the app has OBSERVED, with coverage and limitations on every response.
 *
 *  ft_getEffectiveAccessReview_v1  ADMIN VIEW_EVIDENCE  {}                          grant analysis (projects, roles, permission schemes) of the newest committed run with the deep datasets; names the run to export as a format 5 pack.
 *  ft_getHygieneView_v1            ADMIN VIEW_EVIDENCE  {}                          accounts by type and active state (observed) and groups observed in grants; last activity and membership UNKNOWN.
 *  ft_collectInventory_v1          ADMIN COLLECT        {clientRequestId}           reads fields and trashed fields as the administrator in RESUMABLE steps (15 s budget per call; call again with the same id while status is IN_PROGRESS or WAITING_QUOTA), joins the newest committed run's account and group facts, then stores the next versioned snapshot; replay by clientRequestId.
 *  ft_listInventorySnapshots_v1    ADMIN VIEW_EVIDENCE  {}                          versions oldest first (sequence, hash, time).
 *  ft_getInventorySnapshot_v1      ADMIN VIEW_EVIDENCE  {seq?}                      one version (default newest) with duplicate and no-screen field candidates labelled OBSERVED, usage UNKNOWN.
 *  ft_diffInventory_v1             ADMIN VIEW_EVIDENCE  {fromSeq, toSeq}            semantic difference; a section not complete on both sides is NOT_COMPARABLE.
 *  ft_getDependencyImpact_v1       ADMIN VIEW_EVIDENCE  {} or {kind, name}          permission-scheme, group and role dependencies of the collected projects; or the projects a named scheme, group or role affects.
 *  ft_getDriftMonitor_v1           ADMIN VIEW_EVIDENCE  {}                          the EXISTING drift engine over the two newest deep committed runs of the same context (on demand, not scheduled).
 *  ft_getHealthQueue_v1            ADMIN VIEW_EVIDENCE  {}                          prioritised work queue (no score) with financial candidates; savings UNKNOWN.
 * No write to Jira, no new scope (read:jira-work covers the field reads), no personal data stored (accounts are counted). Not a certification, not a savings figure.
 * Hosted semantics of the field listing expansions (screensCount, contextsCount, lastUsed) are UNVERIFIED; a missing value is UNKNOWN, never zero.
 */
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { accountSectionAndGroups, advanceFields, advanceGroups, advanceIssueTypes, advanceTrashed, schemesOfDeepRun, dependencyIntel, driftMonitor, effectiveAccessReview, healthView, hygieneView, type AdminInventoryPort } from '../../../infra/enterprise/inventoryService';
import { MAX_DRAFT_STEPS, emptySide, listIndex, readLatestDraft, readSnapshot, refOf, requestHashOf, saveSnapshot, writeDraft, type DraftSide, type IndexEntry, type InventoryDraft } from '../../../infra/enterprise/inventoryStore';
import { FIELD_TIME_BUDGET_MS, buildInventoryPayload, catalogCandidates, datasetIdFor, diffInventory, fieldCandidates } from '../../../domain/enterprise/inventory/inventory';
import { accessDisplay, dependencyDisplay, driftDisplay, healthDisplay, hygieneDisplay, snapshotDisplay } from '../../../domain/enterprise/inventory/display';
import { IMPACT_KINDS, type ImpactKind } from '../../../domain/enterprise/inventory/health';
import { NO_ACTOR } from '../../../domain/enterprise/actorRef';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import type { AuditEvent } from '../../../domain/enterprise/sharedContracts';

export type InventoryPortProvider = () => AdminInventoryPort;
type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall) => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });
const noFields = (r: unknown) => Object.keys(payloadOf(r)).length > 0;
const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;
const emit = (e: AuditEvent) => console.log(JSON.stringify({ marker: '[FT_ENTERPRISE_AUDIT]', eventId: e.eventId, kind: e.kind, outcome: e.outcome, capability: e.capability, reasonCode: e.reasonCode, subjectRef: e.subjectRef }));
const auditOf = (c: EnterpriseCall, kind: string, subject: string, reason: string): AuditEvent => {
  const occurredAtUtc = at(c); const body = { kind, occurredAtUtc, subject, reason };
  return { eventId: sha256Hex(canonicalJson(body)).slice(0, 32), occurredAtUtc, kind, actor: NO_ACTOR, capability: 'COLLECT', outcome: 'ALLOWED', subjectRef: subject, evidenceContentHash: null, reasonCode: reason };
};

export function createInventoryModule(portOf: InventoryPortProvider): EnterpriseResolverModule {
  const access: EnterpriseHandler = async (request, call) => (noFields(request) ? bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']) : (async () => { const r = await effectiveAccessReview(call.deps.kv); return ok(call, { ...r, display: accessDisplay(r) }); })());
  const hygiene: EnterpriseHandler = async (request, call) => (noFields(request) ? bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']) : (async () => { const h = await hygieneView(call.deps.kv); return ok(call, { ...h, display: hygieneDisplay(h) }); })());

  const collect: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'clientRequestId') || typeof p.clientRequestId !== 'string' || !REQUEST_ID.test(p.clientRequestId)) return bad(call, 'REQUEST_INVALID', ['CLIENT_REQUEST_ID_INVALID']);
    const kv = call.deps.kv; const clientRequestId = p.clientRequestId; const rh = requestHashOf(clientRequestId);
    const existing = (await listIndex(kv)).entries.find((e) => e.requestHash === rh);
    if (existing) return ok(call, { status: 'REPLAY', seq: existing.seq, recordId: existing.recordId, contentHash: existing.contentHash, reevaluationTriggers: [] });
    // Resumable read (a checkpoint per invocation): the same clientRequestId continues where the last call stopped, until both lists are closed; then one snapshot is saved.
    const cur = await readLatestDraft(kv, rh);
    if (cur.invalid) return bad(call, 'INVENTORY_DRAFT_INVALID');
    const now = at(call);
    const draft: InventoryDraft = cur.draft ?? { schema: 'ft.inventory-draft@1', requestHash: rh, step: 0, startedAtUtc: now, updatedAtUtc: now, fields: emptySide(), trashed: emptySide() };
    if (draft.step >= MAX_DRAFT_STEPS) return bad(call, 'INVENTORY_STEP_LIMIT');
    const port = portOf();
    const t0 = call.deps.clock.nowMs(); const outOfTime = () => call.deps.clock.nowMs() - t0 > FIELD_TIME_BUDGET_MS;
    const fid = datasetIdFor(rh, 'fields'), tid = datasetIdFor(rh, 'trashedFields'), gid = datasetIdFor(rh, 'groupCatalogue'), iid = datasetIdFor(rh, 'issueTypes');
    type Step = { side: DraftSide; pause: 'TIME_BUDGET' | 'RATE_LIMITED' | null; retryAfterSeconds: number | null; error: string | null };
    const idle = (side: DraftSide): Step => ({ side, pause: null, retryAfterSeconds: null, error: null });
    // Lists are advanced in order; a later list starts only when the earlier one is closed (one step budget per call).
    const f = await advanceFields(kv, fid, draft.fields, port, outOfTime);
    const t: Step = f.error || !f.side.done ? idle(draft.trashed) : await advanceTrashed(kv, tid, draft.trashed, port, outOfTime);
    const g: Step = f.error || t.error || !t.side.done ? idle(draft.groups ?? emptySide()) : await advanceGroups(kv, gid, draft.groups ?? emptySide(), port, outOfTime);
    const it: Step = f.error || t.error || g.error || !g.side.done ? idle(draft.issueTypes ?? emptySide()) : await advanceIssueTypes(kv, iid, draft.issueTypes ?? emptySide(), port, outOfTime);
    const failed = f.error ?? t.error ?? g.error ?? it.error;
    if (failed) return bad(call, 'INVENTORY_REFUSED', [failed]);
    const next: InventoryDraft = { ...draft, step: draft.step + 1, updatedAtUtc: now, fields: f.side, trashed: t.side, groups: g.side, issueTypes: it.side };
    if ((await writeDraft(kv, next)) === 'CONFLICT') return { ...bad(call, 'CONFLICT', ['INVENTORY_STEP_TAKEN']), retryable: true };
    const progress = { fieldsRead: next.fields.count, trashedRead: next.trashed.count, groupsRead: next.groups!.count, issueTypesRead: next.issueTypes!.count, fieldsDone: next.fields.done, trashedDone: next.trashed.done, groupsDone: next.groups!.done, issueTypesDone: next.issueTypes!.done, step: next.step };
    if (!next.fields.done || !next.trashed.done || !next.groups!.done || !next.issueTypes!.done) {
      const pause = f.pause ?? t.pause ?? g.pause ?? it.pause;
      return ok(call, { status: pause === 'RATE_LIMITED' ? 'WAITING_QUOTA' : 'IN_PROGRESS', continuation: 'CALL_AGAIN_WITH_SAME_CLIENT_REQUEST_ID', retryAfterSeconds: f.retryAfterSeconds ?? t.retryAfterSeconds ?? g.retryAfterSeconds ?? it.retryAfterSeconds, progress, reevaluationTriggers: [] });
    }
    const schemes = await schemesOfDeepRun(kv);
    const acc = await accountSectionAndGroups(kv);
    let built: ReturnType<typeof buildInventoryPayload> | null = null;
    const saved = await saveSnapshot(kv, { clientRequestId, nowIso: now, build: (seq) => (built = buildInventoryPayload({
      seq, runId: acc.status === 'OK' ? acc.runId : null, runContentHash: acc.status === 'OK' ? acc.runContentHash : null, accounts: acc.status === 'OK' ? acc.accounts : null, groupNames: acc.status === 'OK' ? acc.groupNames : null,
      fields: { complete: next.fields.reason === null, reason: next.fields.reason, unreadable: next.fields.unreadable, readCount: next.fields.count, dataset: refOf(fid, next.fields.chunks) },
      trashed: { complete: next.trashed.reason === null, reason: next.trashed.reason, readCount: next.trashed.count, dataset: refOf(tid, next.trashed.chunks) },
      catalogs: { groups: { complete: next.groups!.reason === null, reason: next.groups!.reason, unreadable: next.groups!.unreadable, readCount: next.groups!.count, dataset: refOf(gid, next.groups!.chunks) },
        issueTypes: { complete: next.issueTypes!.reason === null, reason: next.issueTypes!.reason, unreadable: next.issueTypes!.unreadable, readCount: next.issueTypes!.count, dataset: refOf(iid, next.issueTypes!.chunks) }, schemes },
    })) });
    if (saved.status === 'REFUSED') return bad(call, saved.code === 'CONFLICT' ? 'CONFLICT' : saved.code === 'HISTORY_LIMIT' ? 'HISTORY_LIMIT' : 'INVENTORY_REFUSED', saved.detail);
    const event = auditOf(call, 'INVENTORY_SNAPSHOT_SAVED', `inventory#${saved.seq}`, saved.status); if (saved.status === 'CREATED') emit(event);
    let change: Json | null = null; const triggers: string[] = [];
    if (saved.status === 'CREATED' && saved.seq > 1) {
      const idx = (await listIndex(kv)).entries; const prev = idx.find((e) => e.seq === saved.seq - 1); const cur2 = idx.find((e) => e.seq === saved.seq);
      const a = prev ? await readSnapshot(kv, prev) : null; const b = cur2 ? await readSnapshot(kv, cur2) : null;
      if (a && b) { const d = diffInventory(a, b); change = { fieldsAdded: d.fields.status === 'COMPARED' ? d.fields.added.length : null, fieldsRemoved: d.fields.status === 'COMPARED' ? d.fields.removed.length : null, fieldsChanged: d.fields.status === 'COMPARED' ? d.fields.changed.length : null, diffHash: d.diffHash }; if (d.fields.status === 'COMPARED' && (d.fields.added.length + d.fields.removed.length + d.fields.changed.length) > 0) triggers.push('INVENTORY_CHANGED'); }
    }
    return ok(call, { status: saved.status, seq: saved.seq, recordId: saved.recordId, contentHash: saved.contentHash, fieldsState: built ? (built as ReturnType<typeof buildInventoryPayload>).fields.state : null, fieldsReason: built ? (built as ReturnType<typeof buildInventoryPayload>).fields.reason : null, trashedState: built ? (built as ReturnType<typeof buildInventoryPayload>).trashedFields.state : null, steps: next.step, progress, changeSincePrevious: change, reevaluationTriggers: triggers, auditEventIds: [event.eventId] });
  };

  const list: EnterpriseHandler = async (request, call) => {
    if (noFields(request)) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const { entries, invalid, truncated } = await listIndex(call.deps.kv);
    return ok(call, { snapshots: entries.map((e) => ({ seq: e.seq, recordId: e.recordId, contentHash: e.contentHash, createdAtUtc: e.createdAtUtc })), invalidEntries: invalid, truncated });
  };
  const pick = async (call: EnterpriseCall, seq: number | null): Promise<{ e: IndexEntry; s: NonNullable<Awaited<ReturnType<typeof readSnapshot>>> } | { err: string }> => {
    const { entries } = await listIndex(call.deps.kv);
    const e = seq === null ? entries[entries.length - 1] : entries.find((x) => x.seq === seq);
    if (!e) return { err: 'SNAPSHOT_NOT_FOUND' };
    const s = await readSnapshot(call.deps.kv, e);
    return s ? { e, s } : { err: 'SNAPSHOT_UNREADABLE_OR_ALTERED' };
  };
  const getOne: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'seq') || (p.seq !== undefined && (!Number.isInteger(p.seq) || (p.seq as number) < 1 || (p.seq as number) > 1_000_000))) return bad(call, 'REQUEST_INVALID', ['SEQ_INVALID']);
    const r = await pick(call, p.seq === undefined ? null : (p.seq as number));
    if ('err' in r) return bad(call, r.err);
    let change: ReturnType<typeof diffInventory> | null = null;
    if (r.e.seq > 1) { const prev = await pick(call, r.e.seq - 1); if (!('err' in prev)) change = diffInventory(prev.s, r.s); }
    const out = { change, seq: r.e.seq, recordId: r.e.recordId, contentHash: r.e.contentHash, createdAtUtc: r.e.createdAtUtc, snapshot: r.s.payload, listsState: r.s.listsState, candidates: r.s.fields === null ? null : fieldCandidates(r.s.fields, call.deps.clock.nowMs()), catalogCandidates: r.s.payload.catalogs ? catalogCandidates(r.s.groupCatalogue ?? null, r.s.payload.groups.state === 'UNKNOWN' || r.s.payload.groups.totalObserved > r.s.payload.groups.names.length ? null : r.s.payload.groups.names, r.s.issueTypes ?? null) : null };
    return ok(call, { ...out, display: snapshotDisplay(out) });
  };
  const diff: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'fromSeq' && k !== 'toSeq') || !Number.isInteger(p.fromSeq) || !Number.isInteger(p.toSeq) || (p.fromSeq as number) < 1 || (p.toSeq as number) < 1 || (p.fromSeq as number) >= (p.toSeq as number)) return bad(call, 'REQUEST_INVALID', ['SEQ_RANGE_INVALID']);
    const a = await pick(call, p.fromSeq as number), b = await pick(call, p.toSeq as number);
    if ('err' in a) return bad(call, a.err, ['FROM']); if ('err' in b) return bad(call, b.err, ['TO']);
    return ok(call, diffInventory(a.s, b.s));
  };

  const depend: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request); const keys = Object.keys(p);
    if (keys.some((k) => k !== 'kind' && k !== 'name') || (keys.length !== 0 && keys.length !== 2)) return bad(call, 'REQUEST_INVALID', ['KIND_AND_NAME_TOGETHER']);
    if (keys.length === 2 && (!(IMPACT_KINDS as readonly unknown[]).includes(p.kind) || typeof p.name !== 'string' || p.name.length < 1 || p.name.length > 256)) return bad(call, 'REQUEST_INVALID', ['KIND_OR_NAME_INVALID']);
    const d = await dependencyIntel(call.deps.kv, keys.length === 2 ? { kind: p.kind as ImpactKind, name: p.name as string } : null);
    return ok(call, { ...d, display: dependencyDisplay(d) });
  };
  const drift: EnterpriseHandler = async (request, call) => {
    if (noFields(request)) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const d = await driftMonitor(call.deps.kv, at(call));
    return ok(call, { ...d, display: driftDisplay(d) });
  };
  const health: EnterpriseHandler = async (request, call) => {
    if (noFields(request)) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const h = await healthView(call.deps.kv, call.deps.clock.nowMs());
    return ok(call, { ...h, display: healthDisplay(h) });
  };

  return {
    name: 'inventory',
    resolvers: { ft_getEffectiveAccessReview_v1: access, ft_getHygieneView_v1: hygiene, ft_collectInventory_v1: collect, ft_listInventorySnapshots_v1: list, ft_getInventorySnapshot_v1: getOne, ft_diffInventory_v1: diff, ft_getDependencyImpact_v1: depend, ft_getDriftMonitor_v1: drift, ft_getHealthQueue_v1: health },
    classification: {
      ft_getEffectiveAccessReview_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getHygieneView_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_collectInventory_v1: { class: 'ADMIN', capability: 'COLLECT' },
      ft_listInventorySnapshots_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getInventorySnapshot_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_diffInventory_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_getDependencyImpact_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getDriftMonitor_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getHealthQueue_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    },
  };
}

/** Production provider: the administrator port, loaded lazily (the only `asUser` file of the collection plane; never imported by a scheduled or queue entry). */
const forgeInventoryPort: InventoryPortProvider = () => (require('../../../infra/enterprise/collectionForgeAdmin') as typeof import('../../../infra/enterprise/collectionForgeAdmin')).forgeAdminInventoryPort();
export const inventoryModule: EnterpriseResolverModule = createInventoryModule(forgeInventoryPort);
