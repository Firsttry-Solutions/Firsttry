/**
 * inventoryModule (R68 objective 4000, slices 2-5; XP01/XP02/XP05/XP06). Administrator-only reads of what the app has OBSERVED, with coverage and limitations on every response.
 *
 *  ft_getEffectiveAccessReview_v1  ADMIN VIEW_EVIDENCE  {}                          grant analysis (projects, roles, permission schemes) of the newest committed run with the deep datasets; names the run to export as a format 5 pack.
 *  ft_getHygieneView_v1            ADMIN VIEW_EVIDENCE  {}                          accounts by type and active state (observed) and groups observed in grants; last activity and membership UNKNOWN.
 *  ft_collectInventory_v1          ADMIN COLLECT        {clientRequestId}           reads fields and trashed fields as the administrator in RESUMABLE steps (15 s budget per call; call again with the same id while status is IN_PROGRESS or WAITING_QUOTA), joins the newest committed run's account and group facts, then stores the next versioned snapshot; replay by clientRequestId.
 *  ft_listInventorySnapshots_v1    ADMIN VIEW_EVIDENCE  {}                          versions oldest first (sequence, hash, time).
 *  ft_getInventorySnapshot_v1      ADMIN VIEW_EVIDENCE  {seq?}                      one version (default newest) with duplicate and no-screen field candidates labelled OBSERVED, usage UNKNOWN.
 *  ft_diffInventory_v1             ADMIN VIEW_EVIDENCE  {fromSeq, toSeq, limit?, section?, cursor?}  semantic difference (renames by stable id; same-name removed+added = candidate only), bounded (default 50 per list, max 200) and pageable per section; a section not complete on both sides is NOT_COMPARABLE.
 *  ft_getDependencyImpact_v1       ADMIN VIEW_EVIDENCE  {} or {kind, name}          permission-scheme, group and role dependencies of the collected projects; or the projects a named scheme, group or role affects.
 *  ft_getDriftMonitor_v1           ADMIN VIEW_EVIDENCE  {}                          the EXISTING drift engine over the two newest deep committed runs of the same context (on demand, not scheduled).
 *  ft_getSharingInventory_v1       ADMIN VIEW_EVIDENCE  {}                          filters and dashboards the invoking administrator can see (names and sharing scope; no JQL, no owners); bounded read, PARTIAL if it stops early; visibility gap stated.
 *  ft_getProjectReview_v1          ADMIN VIEW_EVIDENCE  {key}                       one project's observed permission scheme, browse and administer access and findings from the newest deep run; what was not read is listed.
 *  ft_getConfigDocumentation_v1    ADMIN EXPORT_EVIDENCE {seq?}                     human-readable configuration documentation of one saved inventory version (default newest): OBSERVED, PARTIAL and UNKNOWN stated per section; text and JSON; hash over source and content.
 *  ft_searchInventory_v1           ADMIN VIEW_EVIDENCE  {query, seq?}               case-insensitive name or id search across the saved fields, trashed fields, group catalogue, issue types and permission schemes; sections that cannot be searched are named.
 *  ft_getHealthQueue_v1            ADMIN VIEW_EVIDENCE  {}                          prioritised work queue (no score) with financial candidates; savings UNKNOWN.
 * No write to Jira, no new scope (read:jira-work covers the field reads), no personal data stored (accounts are counted). Not a certification, not a savings figure.
 * Hosted semantics of the field listing expansions (screensCount, contextsCount, lastUsed) are UNVERIFIED; a missing value is UNKNOWN, never zero.
 */
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { sharingInventory, projectReview, accountSectionAndGroups, advanceFields, advanceGroups, advanceIssueTypes, advanceTrashed, schemesOfDeepRun, dependencyIntel, driftMonitor, effectiveAccessReview, healthView, hygieneView, type AdminInventoryPort } from '../../../infra/enterprise/inventoryService';
import { MAX_DRAFT_STEPS, emptySide, listIndex, loadListRaw, readLatestDraft, readSnapshot, refOf, requestHashOf, saveSnapshot, writeDraft, type DraftSide, type IndexEntry, type InventoryDraft } from '../../../infra/enterprise/inventoryStore';
import { readinessReport } from '../../../domain/enterprise/inventory/migrationReadiness';
import { boundedDiff, pagedDiff, parsePaging } from '../../../domain/enterprise/inventory/diffView';
import { FIELD_TIME_BUDGET_MS, buildInventoryPayload, catalogCandidates, datasetIdFor, diffInventory, fieldCandidates } from '../../../domain/enterprise/inventory/inventory';
import { withFallbackDisclosure, withVisibility, sharingDisplay, projectReviewDisplay, displayToText, accessDisplay, dependencyDisplay, driftDisplay, healthDisplay, hygieneDisplay, snapshotDisplay } from '../../../domain/enterprise/inventory/display';
import { BUILT_IN_VIEWS, MAX_VIEWS, REVIEW_CATALOGUE, REVIEW_IDS, createViewsEntry, beforeAfterText, resolveView, validateViews, validateViewsEntry, type ViewsEntry } from '../../../domain/enterprise/inventory/views';
import { KEY_FAMILIES, policyVersionKey, ttlFor } from '../../../domain/enterprise/storageKeys';
import { PLAN_ACTIONS, PLAN_TARGET_KINDS, buildChangePlan, licenceCandidates, type PlanRequest } from '../../../domain/enterprise/inventory/changePlan';
import { buildDocument, compareDocuments, verifyDocument, MAX_DOCUMENT_BYTES } from '../../../domain/enterprise/inventory/transfer';
import { compareDisplay, licenceDisplay, planDisplay, snapshotChangeDisplay, verifyDisplay } from '../../../domain/enterprise/inventory/display';
import { IMPACT_KINDS, type ImpactKind } from '../../../domain/enterprise/inventory/health';
import { buildConfigDocumentation, checkQuery, searchDisplay, searchInventory } from '../../../domain/enterprise/inventory/documentation';
import { disclosureDisplay } from '../../../domain/enterprise/inventory/disclosure';
import { MAX_REPORT_PROJECTS, buildReviewReport, type ReportSection } from '../../../domain/enterprise/inventory/report';
import { NO_ACTOR } from '../../../domain/enterprise/actorRef';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import type { AuditEvent } from '../../../domain/enterprise/sharedContracts';

export type InventoryPortProvider = () => AdminInventoryPort;
type Json = Record<string, unknown>;
import { deepDescriptor, deepDescriptorChecked } from '../../../infra/enterprise/inventoryService';
import { wideBeforeAfter, wideText } from '../../../domain/enterprise/inventory/beforeAfterWide';
import { computeDrift, type DriftResult } from '../../../domain/enterprise/drift/driftEngine';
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
  const access: EnterpriseHandler = async (request, call) => (noFields(request) ? bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']) : (async () => { const r = await effectiveAccessReview(call.deps.kv); return ok(call, withFallbackDisclosure({ ...r, display: withVisibility(accessDisplay(r), r.status === 'NOT_AVAILABLE' ? null : r.coverage.projectsNotEvaluated) }, call.deps.clock.nowMs())); })());
  const hygiene: EnterpriseHandler = async (request, call) => (noFields(request) ? bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']) : (async () => { const h = await hygieneView(call.deps.kv); return ok(call, withFallbackDisclosure({ ...h, display: hygieneDisplay(h) }, call.deps.clock.nowMs())); })());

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
    return ok(call, { snapshots: entries.map((e) => ({ seq: e.seq, recordId: e.recordId, contentHash: e.contentHash, createdAtUtc: e.createdAtUtc, coverage: e.coverage ?? null, coverageLabel: e.coverage ? (Object.values(e.coverage).every((v) => v === 'COMPLETE') ? 'COMPLETE' : 'PARTIAL') : 'LEGACY_COVERAGE_NOT_RECORDED' })), invalidEntries: invalid, truncated });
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
    if (Object.keys(p).some((k) => !['fromSeq', 'toSeq', 'limit', 'section', 'cursor'].includes(k)) || !Number.isInteger(p.fromSeq) || !Number.isInteger(p.toSeq) || (p.fromSeq as number) < 1 || (p.toSeq as number) < 1 || (p.fromSeq as number) >= (p.toSeq as number)) return bad(call, 'REQUEST_INVALID', ['SEQ_RANGE_INVALID']);
    const paging = parsePaging(p); if (paging.ok === false) return bad(call, 'REQUEST_INVALID', [paging.reason]);
    const a = await pick(call, p.fromSeq as number), b = await pick(call, p.toSeq as number);
    if ('err' in a) return bad(call, a.err, ['FROM']); if ('err' in b) return bad(call, b.err, ['TO']);
    const full = diffInventory(a.s, b.s);
    return ok(call, paging.section ? pagedDiff(full, paging.section, paging.offset, paging.limit) : boundedDiff(full, paging.limit));   // bounded: one response never carries an unbounded list (R77 B2)
  };

  const depend: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request); const keys = Object.keys(p);
    if (keys.some((k) => k !== 'kind' && k !== 'name') || (keys.length !== 0 && keys.length !== 2)) return bad(call, 'REQUEST_INVALID', ['KIND_AND_NAME_TOGETHER']);
    if (keys.length === 2 && (!(IMPACT_KINDS as readonly unknown[]).includes(p.kind) || typeof p.name !== 'string' || p.name.length < 1 || p.name.length > 256)) return bad(call, 'REQUEST_INVALID', ['KIND_OR_NAME_INVALID']);
    const d = await dependencyIntel(call.deps.kv, keys.length === 2 ? { kind: p.kind as ImpactKind, name: p.name as string } : null);
    return ok(call, withFallbackDisclosure({ ...d, display: withVisibility(dependencyDisplay(d), null) }, call.deps.clock.nowMs()));
  };
  const drift: EnterpriseHandler = async (request, call) => {
    if (noFields(request)) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const d = await driftMonitor(call.deps.kv, at(call));
    return ok(call, withFallbackDisclosure({ ...d, display: withVisibility(driftDisplay(d), null) }, call.deps.clock.nowMs()));
  };
  const health: EnterpriseHandler = async (request, call) => {
    if (noFields(request)) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const h = await healthView(call.deps.kv, call.deps.clock.nowMs(), call.deps.campaigns);
    return ok(call, withFallbackDisclosure({ ...h, display: withVisibility(healthDisplay(h), null) }, call.deps.clock.nowMs()));
  };

  const exportOne: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'seq') || (p.seq !== undefined && (!Number.isInteger(p.seq) || (p.seq as number) < 1 || (p.seq as number) > 1_000_000))) return bad(call, 'REQUEST_INVALID', ['SEQ_INVALID']);
    const { entries } = await listIndex(call.deps.kv);
    const e = p.seq === undefined ? entries[entries.length - 1] : entries.find((x) => x.seq === p.seq);
    if (!e) return bad(call, 'SNAPSHOT_NOT_FOUND');
    const s = await readSnapshot(call.deps.kv, e); if (!s) return bad(call, 'SNAPSHOT_UNREADABLE_OR_ALTERED');
    const raw = async (ref: Parameters<typeof loadListRaw>[1]) => { const r = await loadListRaw(call.deps.kv, ref); return typeof r === 'string' ? r : r; };
    const f = await raw(s.payload.fields.dataset), t = await raw(s.payload.trashedFields.dataset), g = await raw(s.payload.catalogs?.groupCatalogue.dataset ?? null), it = await raw(s.payload.catalogs?.issueTypes.dataset ?? null);
    const bad2 = [f, t, g, it].find((x) => typeof x === 'string');
    if (bad2) return bad(call, 'LISTS_NOT_AVAILABLE', [String(bad2)]);   // RAW_EXPIRED or INTEGRITY_FAILED: nothing partial is exported as if complete
    const doc = buildDocument({ record: s.record, exportedAtUtc: at(call), lists: { fields: s.payload.fields.dataset === null ? null : f as unknown[], trashed: s.payload.trashedFields.dataset === null ? null : t as unknown[], groupCatalogue: s.payload.catalogs?.groupCatalogue.dataset == null ? null : g as unknown[], issueTypes: s.payload.catalogs?.issueTypes.dataset == null ? null : it as unknown[] } });
    if ('error' in doc) return bad(call, doc.error, [`LIMIT_${MAX_DOCUMENT_BYTES}_BYTES`]);
    const event = auditOf(call, 'INVENTORY_EXPORTED', `inventory#${e.seq}`, 'EXPORTED'); emit(event);
    return ok(call, { seq: e.seq, document: doc, documentHash: doc.documentHash, filename: `firsttry-inventory-v${e.seq}-${doc.documentHash.slice(0, 12)}.json`, auditEventIds: [event.eventId] });
  };
  const docInput = (request: unknown): { document?: unknown; err?: string } => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'document') || p.document === undefined) return { err: 'DOCUMENT_REQUIRED' };
    return { document: p.document };
  };
  const verifyDoc: EnterpriseHandler = async (request, call) => {
    const i = docInput(request); if (i.err) return bad(call, 'REQUEST_INVALID', [i.err]);
    const v = verifyDocument(i.document);
    if (v.ok === false) { const out = { ok: false, code: v.code, detail: v.detail }; return ok(call, { ...out, display: verifyDisplay(out) }); }
    const m = (await listIndex(call.deps.kv)).entries.find((x) => x.contentHash === v.recordContentHash);
    const out = { ok: true, matchesStoredVersion: m ? m.seq : null, recordContentHash: v.recordContentHash };
    return ok(call, { ...out, display: verifyDisplay(out) });
  };
  const compareDoc: EnterpriseHandler = async (request, call) => {
    const p0 = payloadOf(request);
    if (Object.keys(p0).some((k) => k !== 'document' && k !== 'targetDocument') || p0.document === undefined) return bad(call, 'REQUEST_INVALID', ['DOCUMENT_REQUIRED']);
    const v = verifyDocument(p0.document);
    if (v.ok === false) return bad(call, 'DOCUMENT_INVALID', [v.code]);   // an unverified file is never compared
    const doc = p0.document as { lists: Parameters<typeof compareDocuments>[0]['lists'] };
    const sourceSide = { payload: v.payload, lists: doc.lists };
    if (p0.targetDocument !== undefined) {   // B12: two exported files (before and after a migration, or two sites); stored versions are not read
      if (JSON.stringify(p0.document).length + JSON.stringify(p0.targetDocument).length > MAX_DOCUMENT_BYTES) return bad(call, 'REQUEST_INVALID', [`COMBINED_LIMIT_${MAX_DOCUMENT_BYTES}_BYTES`]);
      const tv = verifyDocument(p0.targetDocument);
      if (tv.ok === false) return bad(call, 'DOCUMENT_INVALID', ['TARGET', tv.code]);
      const tdoc = p0.targetDocument as { lists: Parameters<typeof compareDocuments>[0]['lists'] }; const targetSide = { payload: tv.payload, lists: tdoc.lists };
      const c = compareDocuments(sourceSide, targetSide);
      return ok(call, { ...c, mode: 'TWO_DOCUMENTS', sourceSeq: v.payload.seq, targetSeq: tv.payload.seq, readiness: readinessReport(sourceSide, targetSide), display: compareDisplay(c, { sourceSeq: v.payload.seq, targetSeq: tv.payload.seq }) });
    }
    const { entries } = await listIndex(call.deps.kv); const e = entries[entries.length - 1];
    if (!e) return bad(call, 'SNAPSHOT_NOT_FOUND', ['TAKE_A_SNAPSHOT_FIRST']);
    const t = await readSnapshot(call.deps.kv, e); if (!t) return bad(call, 'SNAPSHOT_UNREADABLE_OR_ALTERED');
    const targetSide = { payload: t.payload, lists: { fields: t.fields ?? null, trashed: t.trashed ?? null, groupCatalogue: t.groupCatalogue ?? null, issueTypes: t.issueTypes ?? null } };
    const c = compareDocuments(sourceSide, targetSide);
    return ok(call, { ...c, mode: 'STORED_NEWEST', sourceSeq: v.payload.seq, targetSeq: t.payload.seq, readiness: readinessReport(sourceSide, targetSide), display: compareDisplay(c, { sourceSeq: v.payload.seq, targetSeq: t.payload.seq }) });
  };

  // ---- saved review views (installation-wide, immutable hash-linked versions) and the before/after report ----
  const VIEWS_ID = '_review-views';
  const latestViews = async (kv: EnterpriseCall['deps']['kv']): Promise<{ entry: ViewsEntry | null; invalid: boolean }> => {
    const prefix = `${KEY_FAMILIES.POLICY_VERSION.prefix}${VIEWS_ID}:`; let cursor: string | null = null, last: string | null = null;
    do { const pg = await kv.list(prefix, cursor, 50); for (const k of pg.keys) if (last === null || k > last) last = k; cursor = pg.nextCursor; } while (cursor !== null);
    if (last === null) return { entry: null, invalid: false };
    const e = validateViewsEntry(await kv.get(last));
    return e && policyVersionKey(VIEWS_ID, e.seq) === last ? { entry: e, invalid: false } : { entry: null, invalid: true };
  };
  const getViews: EnterpriseHandler = async (request, call) => {
    if (noFields(request)) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const { entry, invalid } = await latestViews(call.deps.kv);
    if (invalid) return bad(call, 'VIEWS_STORE_INVALID');
    return ok(call, { seq: entry ? entry.seq : 0, builtIn: BUILT_IN_VIEWS.map(resolveView), saved: (entry ? entry.views : []).map(resolveView), limits: { maxViews: MAX_VIEWS }, catalogue: REVIEW_IDS.map((id) => ({ id, title: REVIEW_CATALOGUE[id].title })) });
  };
  const saveViews: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'views' && k !== 'expectedSeq') || !Number.isInteger(p.expectedSeq) || (p.expectedSeq as number) < 0 || (p.expectedSeq as number) > 100_000) return bad(call, 'REQUEST_INVALID', ['EXPECTED_SEQ_INVALID']);
    const v = validateViews(p.views); if (v.ok === false) return bad(call, 'REQUEST_INVALID', v.errors);
    const { entry, invalid } = await latestViews(call.deps.kv); if (invalid) return bad(call, 'VIEWS_STORE_INVALID');
    const cur = entry ? entry.seq : 0;
    if (cur === (p.expectedSeq as number) + 1 && entry && JSON.stringify(entry.views) === JSON.stringify(v.value)) return ok(call, { status: 'REPLAY', seq: cur, saved: entry.views.map(resolveView) });
    if (cur !== p.expectedSeq) return bad(call, 'CONFLICT', ['VIEWS_CHANGED']);
    const made = createViewsEntry({ seq: cur + 1, views: v.value, savedAtUtc: at(call) }, entry);
    try { await call.deps.kv.set(policyVersionKey(VIEWS_ID, made.seq), made, { ttl: ttlFor('POLICY_VERSION'), failIfExists: true }); } catch (e) { if ((await latestViews(call.deps.kv)).entry?.seq === made.seq) return bad(call, 'CONFLICT', ['VIEWS_CHANGED']); throw e; }
    const event = auditOf(call, 'REVIEW_VIEWS_SAVED', `views#${made.seq}`, 'SAVED'); emit(event);
    return ok(call, { status: 'APPLIED', seq: made.seq, saved: made.views.map(resolveView), auditEventIds: [event.eventId] });
  };
  const beforeAfter: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request); const keys = Object.keys(p);
    if (keys.some((k) => k !== 'fromSeq' && k !== 'toSeq') || (keys.length !== 0 && keys.length !== 2)) return bad(call, 'REQUEST_INVALID', ['FROM_AND_TO_TOGETHER']);
    const { entries } = await listIndex(call.deps.kv);
    let from: IndexEntry | undefined, to: IndexEntry | undefined;
    if (keys.length === 2) { if (!Number.isInteger(p.fromSeq) || !Number.isInteger(p.toSeq) || (p.fromSeq as number) >= (p.toSeq as number) || (p.fromSeq as number) < 1) return bad(call, 'REQUEST_INVALID', ['SEQ_RANGE_INVALID']); from = entries.find((e) => e.seq === p.fromSeq); to = entries.find((e) => e.seq === p.toSeq); }
    else if (entries.length >= 2) { from = entries[entries.length - 2]; to = entries[entries.length - 1]; }
    if (!from || !to) { const out = { status: 'NOT_AVAILABLE' as const, reason: keys.length === 2 ? 'SNAPSHOT_NOT_FOUND' : 'FEWER_THAN_TWO_SNAPSHOTS' }; return ok(call, { ...out, display: { id: 'change', title: 'Before and after report', statement: '', sections: [{ heading: 'Status', rows: [{ state: 'NOT_AVAILABLE', label: 'Not enough versions', detail: `Reason: ${out.reason}. Take at least two field inventory snapshots.` }] }] } }); }
    const a = await readSnapshot(call.deps.kv, from), b = await readSnapshot(call.deps.kv, to);
    if (!a || !b) return bad(call, 'SNAPSHOT_UNREADABLE_OR_ALTERED');
    const d = diffInventory(a, b);
    const meta = { fromSeq: from.seq, toSeq: to.seq, fromAtUtc: from.createdAtUtc, toAtUtc: to.createdAtUtc };
    // D09: wider sections (access drift between the two versions' committed runs through the EXISTING engine; other kinds named honestly).
    let accessDrift: DriftResult | null = null; let accessEvidence: 'NO_RUN_LINK' | 'RUN_NOT_READABLE' | 'READ' = 'NO_RUN_LINK';
    const ra = a.payload.source.runId, rb = b.payload.source.runId;
    if (ra !== null && rb !== null) { const nowIso = new Date(call.deps.clock.nowMs()).toISOString(); const [rx, ry] = await Promise.all([deepDescriptorChecked(() => deepDescriptor(call.deps.kv, ra, nowIso, { schemeIds: true })), deepDescriptorChecked(() => deepDescriptor(call.deps.kv, rb, nowIso, { schemeIds: true }))]); const x = rx.descriptor, y = ry.descriptor; if (x && y) { accessDrift = computeDrift(x, y); accessEvidence = 'READ'; } else accessEvidence = 'RUN_NOT_READABLE'; }
    const wide = wideBeforeAfter({ diff: d, accessDrift, accessEvidence });
    const text = beforeAfterText(d, meta) + '\n' + wideText(wide).join('\n');
    return ok(call, { status: 'OK', ...meta, diffHash: d.diffHash, wide, reportText: text, filename: `firsttry-before-after-v${from.seq}-v${to.seq}.txt`, display: snapshotChangeDisplay(d, meta, wide) });
  };

  // ---- dry-run change plan (read only, no execution path) and licence review candidates (verified data only) ----
  const planChange: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'kind' && k !== 'name' && k !== 'action') || !(PLAN_TARGET_KINDS as readonly unknown[]).includes(p.kind) || !(PLAN_ACTIONS as readonly unknown[]).includes(p.action)
      || typeof p.name !== 'string' || p.name.length < 1 || p.name.length > 256 || /[\u0000-\u001f]/.test(p.name)) return bad(call, 'REQUEST_INVALID', ['KIND_NAME_ACTION_INVALID']);
    const r: PlanRequest = { kind: p.kind as PlanRequest['kind'], name: p.name, action: p.action as PlanRequest['action'] };
    const nowMs = call.deps.clock.nowMs(); const kv = call.deps.kv;
    let permissionImpact: Parameters<typeof buildChangePlan>[0]['permissionImpact'] = null; let catalogMatches: Parameters<typeof buildChangePlan>[0]['catalogMatches'] = null; let inventorySeq: number | null = null;
    if (r.kind === 'SCHEME' || r.kind === 'GROUP' || r.kind === 'ROLE') {
      const d = await dependencyIntel(kv, { kind: r.kind, name: r.name });
      permissionImpact = d.status === 'OK' && 'impact' in d && d.impact ? { status: 'OK', found: d.impact.found, projectCount: d.impact.projectCount, projectKeys: d.impact.projectKeys, truncated: d.impact.truncated, projectsNotEvaluated: d.impact.projectsNotEvaluated, collectedAtMs: Date.parse(d.evidence.collectedAtUtc) } : { status: 'NOT_AVAILABLE', reason: d.status === 'NOT_AVAILABLE' ? d.reason : 'NO_EVIDENCE' };
    } else {
      const { entries } = await listIndex(kv); const e = entries[entries.length - 1];
      const snap = e ? await readSnapshot(kv, e) : null;
      if (snap) {
        inventorySeq = snap.payload.seq; const key = r.name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        const nm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        if (r.kind === 'FIELD' && snap.fields) catalogMatches = snap.fields.filter((f) => f.i === r.name || nm(f.n) === key).map((f) => ({ id: f.i, name: f.n, detail: `${f.c ? 'Custom' : 'System'} field, type ${f.t}; observed on ${f.s === null ? 'an unknown number of' : f.s} screen(s); contexts ${f.x === null ? 'unknown' : f.x}.` }));
        if (r.kind === 'ISSUE_TYPE' && snap.issueTypes) catalogMatches = snap.issueTypes.filter((t) => t.i === r.name || nm(t.n) === key).map((t) => ({ id: t.i, name: t.n, detail: `${t.s ? 'Sub-task' : 'Standard'} type${t.p ? ', project-scoped' : ''}.` }));
      }
    }
    const plan = buildChangePlan({ request: r, nowMs, permissionImpact, catalogMatches, inventorySeq });
    const event = auditOf(call, 'CHANGE_PLAN_VIEWED', `${r.kind}:${plan.planHash.slice(0, 16)}`, plan.status); emit(event);
    return ok(call, { ...plan, display: planDisplay(plan), auditEventIds: [event.eventId] });
  };
  const licence: EnterpriseHandler = async (request, call) => {
    if (noFields(request)) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const a = await accountSectionAndGroups(call.deps.kv);
    const v = a.status === 'OK' ? licenceCandidates(a.accounts) : { status: 'NOT_AVAILABLE' as const, reason: a.reason };
    const evidence = a.status === 'OK' ? { runId: a.runId, collectedAtUtc: a.collectedAtUtc, newerRunsSkipped: a.newerRunsSkipped } : { runId: null, collectedAtUtc: null, newerRunsSkipped: a.newerRunsSkipped };
    return ok(call, withFallbackDisclosure({ ...v, evidence, display: licenceDisplay(v) }, call.deps.clock.nowMs()));
  };

  /** The live read itself (no entitlement decision: the callers decide first). */
  const sharingRead: EnterpriseHandler = async (request, call) => {
    if (noFields(request)) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const t0 = call.deps.clock.nowMs();
    const v = await sharingInventory(portOf(), () => call.deps.clock.nowMs() - t0 > FIELD_TIME_BUDGET_MS);
    const display = sharingDisplay(v);
    return ok(call, { ...v, display, text: displayToText(display) });
  };
  // R77-L2: this key reads filters and dashboards LIVE from Jira (no stored version), so it is NEW_PAID_WORK in the lapse table (KEY_LAPSE_CLASS) and ADMIN_LICENSED in the registry: the CENTRAL decision refuses it, with the typed licence reason, BEFORE this handler runs (zero Jira calls).
  // There is no second in-handler gate: the stored counterpart (ft_getReviewReport_v1) stays free floor. The report assembly below still probes the entitlement for its own live section.
  const sharing: EnterpriseHandler = sharingRead;
  const projectRev: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'key') || typeof p.key !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{1,9}$/.test(p.key)) return bad(call, 'REQUEST_INVALID', ['PROJECT_KEY_INVALID']);
    const v = await projectReview(call.deps.kv, p.key);
    const display = projectReviewDisplay(v);
    return ok(call, withFallbackDisclosure({ ...v, display, text: displayToText(display) }, call.deps.clock.nowMs()));
  };

  const disclosure: EnterpriseHandler = async (request, call) => (noFields(request) ? bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']) : ok(call, { display: disclosureDisplay() }));
  /** Combined access and configuration review (assembly of the reviews above; no new engine). Reads committed evidence and, for the filters and dashboards section, the administrator lists. */
  const report: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    const keys = p.projectKeys;
    if (Object.keys(p).some((k) => k !== 'projectKeys') || (keys !== undefined && (!Array.isArray(keys) || keys.length > MAX_REPORT_PROJECTS || keys.some((k) => typeof k !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{1,9}$/.test(k))))) return bad(call, 'REQUEST_INVALID', ['PROJECT_KEYS_INVALID']);
    const via = async (id: string, title: string, h: EnterpriseHandler, req: unknown): Promise<ReportSection> => {
      const r = await h(req, call) as { ok?: boolean; code?: string; data?: { display?: unknown; status?: string; reason?: string } };
      if (!r || r.ok !== true || !r.data || !r.data.display) return { id, title, status: 'NOT_AVAILABLE', display: null, reason: String((r && r.code) || 'NOT_READABLE') };
      if (r.data.status === 'NOT_AVAILABLE') return { id, title, status: 'NOT_AVAILABLE', display: r.data.display as never, reason: String(r.data.reason ?? 'NOT_AVAILABLE') };
      return { id, title, status: 'INCLUDED', display: r.data.display as never, reason: null };
    };
    let liveAllowed = false;   // entitlement probe for NEW live analysis (NEW_PAID_WORK): a throwing or missing decision is a denial, never an allow
    try { const d = await call.deps.authorize('VIEW_CAMPAIGNS', request, { attribution: 'NONE', separation: null, workClass: 'NEW_PAID_WORK' }); liveAllowed = !!d && (d as { allow?: unknown }).allow === true; } catch { liveAllowed = false; }
    const sections: ReportSection[] = [
      await via('access', 'Effective access review', access, {}), await via('hygiene', 'Group and account hygiene', hygiene, {}),
      await via('inventory', 'Field inventory (newest saved version)', getOne, {}),
      // R76G split: the stored report (access, hygiene, inventory, project reviews) is free floor in every licence state; the filters-and-dashboards section is a LIVE Jira analysis (new work) and is generated only for an entitled, fresh licence.
      liveAllowed ? await via('sharing', 'Filters and dashboards', sharingRead, {}) : { id: 'sharing', title: 'Filters and dashboards', status: 'NOT_AVAILABLE' as const, display: null, reason: 'LIVE_ANALYSIS_NOT_PART_OF_STORED_EXPORT' },
      ...(await Promise.all(((keys as string[] | undefined) ?? []).map((k) => via(`project-${k}`, `Project ${k}`, projectRev, { payload: { key: k } })))),
    ];
    const r = buildReviewReport(at(call), sections);
    const event = auditOf(call, 'REVIEW_REPORT_EXPORTED', r.report.contentHash.slice(0, 16), 'EXPORTED'); emit(event);
    return ok(call, { document: r.report, text: r.text, filename: r.filename, auditEventIds: [event.eventId] });
  };

  const srcOf = (e: IndexEntry) => ({ seq: e.seq, recordId: e.recordId, contentHash: e.contentHash, createdAtUtc: e.createdAtUtc });
  const seqOk = (p: Json) => p.seq === undefined || (Number.isInteger(p.seq) && (p.seq as number) >= 1 && (p.seq as number) <= 1_000_000);
  const configDoc: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'seq') || !seqOk(p)) return bad(call, 'REQUEST_INVALID', ['SEQ_INVALID']);
    const r = await pick(call, p.seq === undefined ? null : (p.seq as number));
    if ('err' in r) return bad(call, r.err);
    const d = buildConfigDocumentation({ ...r.s, source: srcOf(r.e) }, at(call));
    const event = auditOf(call, 'CONFIG_DOCUMENTATION_EXPORTED', `inventory#${r.e.seq}`, 'EXPORTED'); emit(event);
    return ok(call, { document: d.document, text: d.text, filename: d.filename, display: d.document.display, auditEventIds: [event.eventId] });
  };
  const searchInv: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'query' && k !== 'seq') || !seqOk(p)) return bad(call, 'REQUEST_INVALID', ['SEQ_OR_FIELD_INVALID']);
    const q = checkQuery(p.query); if (q.ok === false) return bad(call, 'REQUEST_INVALID', [q.code]);
    const r = await pick(call, p.seq === undefined ? null : (p.seq as number));
    if ('err' in r) return bad(call, r.err);
    const res = searchInventory({ ...r.s, source: srcOf(r.e) }, q.query);
    return ok(call, { ...res, display: searchDisplay(res) });
  };

  return {
    name: 'inventory',
    resolvers: { ft_getEffectiveAccessReview_v1: access, ft_getHygieneView_v1: hygiene, ft_collectInventory_v1: collect, ft_listInventorySnapshots_v1: list, ft_getInventorySnapshot_v1: getOne, ft_diffInventory_v1: diff, ft_getDependencyImpact_v1: depend, ft_getDriftMonitor_v1: drift, ft_getHealthQueue_v1: health, ft_exportInventorySnapshot_v1: exportOne, ft_verifyInventoryDocument_v1: verifyDoc, ft_compareInventoryDocument_v1: compareDoc, ft_getReviewViews_v1: getViews, ft_saveReviewViews_v1: saveViews, ft_getBeforeAfter_v1: beforeAfter, ft_planChange_v1: planChange, ft_getLicenceCandidates_v1: licence, ft_getSharingInventory_v1: sharing, ft_getProjectReview_v1: projectRev, ft_getReviewReport_v1: report, ft_getAppDisclosure_v1: disclosure, ft_getConfigDocumentation_v1: configDoc, ft_searchInventory_v1: searchInv },
    classification: {
      ft_getEffectiveAccessReview_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getHygieneView_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_collectInventory_v1: { class: 'ADMIN', capability: 'COLLECT' },
      ft_listInventorySnapshots_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getInventorySnapshot_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_diffInventory_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_getDependencyImpact_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getDriftMonitor_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getHealthQueue_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_exportInventorySnapshot_v1: { class: 'ADMIN', capability: 'EXPORT_EVIDENCE' }, ft_verifyInventoryDocument_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_compareInventoryDocument_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_getReviewViews_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_saveReviewViews_v1: { class: 'ADMIN_LICENSED', capability: 'CONFIGURE' }, ft_getBeforeAfter_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_planChange_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getLicenceCandidates_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_getSharingInventory_v1: { class: 'ADMIN_LICENSED', capability: 'VIEW_CAMPAIGNS' }, ft_getProjectReview_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getReviewReport_v1: { class: 'ADMIN', capability: 'EXPORT_EVIDENCE' }, ft_getAppDisclosure_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_getConfigDocumentation_v1: { class: 'ADMIN', capability: 'EXPORT_EVIDENCE' }, ft_searchInventory_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }
    },
  };
}

/** Production provider: the administrator port, loaded lazily (the only `asUser` file of the collection plane; never imported by a scheduled or queue entry). */
const forgeInventoryPort: InventoryPortProvider = () => (require('../../../infra/enterprise/collectionForgeAdmin') as typeof import('../../../infra/enterprise/collectionForgeAdmin')).forgeAdminInventoryPort();
export const inventoryModule: EnterpriseResolverModule = createInventoryModule(forgeInventoryPort);
