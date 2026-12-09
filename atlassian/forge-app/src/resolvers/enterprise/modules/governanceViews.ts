/**
 * governanceViewsModule (R76d reachability): the READERS the administrator gadget needs for two already-built, already-stored governance outputs. No resolver here writes anything except an audit marker.
 *
 *  ft_getExceptionsView_v1   ADMIN VIEW_EVIDENCE (free floor: a stored read is never paywalled)  {} | {page:{cursor?,limit?,scope?,filter?}}   R76h: BOUNDED. {} = summary counts + the top 200 items; {page} = one cursor page of the complete detail (pinned snapshot). The pre-R76h text follows.  the governance-by-exception ledger view (readExceptionsView: fixed ordering, no score) joined with the
 *                            delivery state of each notification candidate of the latest committed run (readLatestOutputs). Escalation is the DERIVED state stored by the evaluator, never client-computed.
 *                            No ledger yet = available:false (never an all-clear). Capped list: the rest is counted in notShown (never silent). Coverage and incompleteness are always disclosed.
 *  ft_getBriefing_v1         ADMIN VIEW_EVIDENCE   {}   the newest stored ADMIN management briefing, RE-AUTHORISED for the invoking viewer at view time (briefing/view.ts: stored hash verified, every statement's own
 *                            capability and project checked now, a lapsed licence keeps FREE statements only). DENIED / NOT_FOUND / INTEGRITY_FAILURE are statuses with plain text, never the stored text.
 *  ft_downloadBriefing_v1    ADMIN VIEW_EVIDENCE   {briefingId}   the portable zip of the RE-AUTHORISED view (base64 + sha256 + the file names); authority is checked again at download time. Audited.
 */
import { createHash } from 'node:crypto';
import { isRateLimited, retryAfterOf } from '../../../domain/enterprise/kvPort';
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import type { AuditEvent, AuthDecision, Capability } from '../../../domain/enterprise/sharedContracts';
import { PAGE_DEFAULT_LIMIT, PAGE_MAX_LIMIT, readExceptionsHeadline, readExceptionsPage, type ExceptionsSnapshot, type PageRequest, type PageScope } from '../../../domain/enterprise/exceptions/ledgerStore';
import type { ViewItem } from '../../../domain/enterprise/exceptions/exceptionsView';
import { downloadBriefing, tierGatedViewer, viewBriefing, type Viewer, type ViewResult } from '../../../domain/enterprise/briefing/view';
import { paidFeaturesAllowed } from '../../../domain/enterprise/entitlement';
import { createKvBriefingStore } from '../../../infra/enterprise/systemGovernanceSteps';
import { NO_ACTOR } from '../../../domain/enterprise/actorRef';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';

type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall): string => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });
const ENVELOPE = new Set(['uiReqId', 'correlationId', 'ui_req_id', 'correlation_id']);
const noExtra = (p: Json, allowed: readonly string[]): boolean => Object.keys(p).every((k) => allowed.includes(k) || ENVELOPE.has(k));
export const EXCEPTIONS_LIST_CAP = 200;
const BRIEFING_ID = /^brf-[a-z_]{1,24}-i\d{6}$/;
export const BRIEFING_TEXT: Readonly<Record<string, string>> = Object.freeze({
  NOT_FOUND: 'No management briefing has been generated yet. Briefings are made by the optional scheduled step (a paid feature) after it has been switched on; nothing is implied about your risks.',
  DENIED: 'Your current access does not include this briefing. Nothing from it is shown.',
  INTEGRITY_FAILURE: 'The stored briefing failed its integrity check, so it is not shown.',
});

const emit = (e: AuditEvent): void => console.log(JSON.stringify({ marker: '[FT_ENTERPRISE_AUDIT]', eventId: e.eventId, kind: e.kind, outcome: e.outcome, capability: e.capability, reasonCode: e.reasonCode, subjectRef: e.subjectRef }));

const SEV_RE = /^[A-Z_]{3,20}$/, STATE_RE = /^[A-Z_]{3,30}$/, FINDING_RE = /^[A-Z0-9_]{1,64}$/, PROJECT_RE = /^[A-Za-z0-9_-]{1,64}$/, CURSOR_RE = /^[A-Za-z0-9_-]{1,512}$/;
type Delivery = { state: string; attempts: number; failureCode: string | null; nextRetryAtUtc: string | null; acknowledgedAtUtc: string | null };
const deliveryDto = (d: { state: string; attempts: number; failureCode: string | null; nextRetryAtUtc: string | null; acknowledgedAtUtc: string | null } | undefined): Delivery | null => (d ? { state: d.state, attempts: d.attempts, failureCode: d.failureCode, nextRetryAtUtc: d.nextRetryAtUtc, acknowledgedAtUtc: d.acknowledgedAtUtc } : null);
const itemDto = (x: ViewItem, delivery: Delivery | null) => ({
  ref: x.identityKey, findingId: x.findingId, projectId: x.projectId, severity: x.severity, state: x.state, group: x.group, escalation: x.escalation, escalationReasons: [...x.escalationReasons], explanation: x.explanation,
  changedSince: x.changedSince.kind, occurrences: x.occurrences, firstSeenUtc: x.firstSeenUtc, notCovered: [...x.notCovered], delivery,
});
const snapshotDto = (s: ExceptionsSnapshot) => ({ version: s.version, runId: s.runId, observedAtUtc: s.observedAtUtc });
/** Parses the optional `page` request; null = invalid. Every field is validated, nothing is passed through. */
function parsePage(v: unknown): PageRequest | null {
  const p = plain(v); if (!p || !noExtra(p, ['cursor', 'limit', 'scope', 'filter'])) return null;
  if (p.cursor !== undefined && p.cursor !== null && (typeof p.cursor !== 'string' || !CURSOR_RE.test(p.cursor))) return null;
  if (p.limit !== undefined && (!Number.isInteger(p.limit) || (p.limit as number) < 1 || (p.limit as number) > PAGE_MAX_LIMIT)) return null;
  if (p.scope !== undefined && p.scope !== 'ACTIONABLE' && p.scope !== 'ALL') return null;
  let filter: { severity?: string; state?: string; findingId?: string; projectId?: string; escalation?: boolean } | undefined;
  if (p.filter !== undefined) {
    const f = plain(p.filter); if (!f || !noExtra(f, ['severity', 'state', 'findingId', 'projectId', 'escalation'])) return null;
    const ok1 = (x: unknown, re: RegExp): boolean => x === undefined || (typeof x === 'string' && re.test(x));
    if (!ok1(f.severity, SEV_RE) || !ok1(f.state, STATE_RE) || !ok1(f.findingId, FINDING_RE) || !ok1(f.projectId, PROJECT_RE) || (f.escalation !== undefined && typeof f.escalation !== 'boolean')) return null;
    filter = {}; for (const k of ['severity', 'state', 'findingId', 'projectId', 'escalation'] as const) if (f[k] !== undefined) (filter as Record<string, unknown>)[k] = f[k];
  }
  return { ...(p.cursor ? { cursor: p.cursor as string } : {}), ...(p.limit !== undefined ? { limit: p.limit as number } : {}), ...(p.scope ? { scope: p.scope as PageScope } : {}), ...(filter ? { filter } : {}) };
}

/**
 * Bounded by construction (R76h): no payload (headline) = summary counts + the top EXCEPTIONS_LIST_CAP items in priority order; `{page}` = one cursor page of the COMPLETE detail (stable order, pinned snapshot).
 * Neither mode builds or returns a list that grows with the ledger.
 */
const exceptionsView: EnterpriseHandler = async (request, call) => {
  const payload = payloadOf(request);
  if (!noExtra(payload, ['page'])) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  if (payload.page !== undefined) {
    const pr = parsePage(payload.page); if (!pr) return bad(call, 'REQUEST_INVALID', ['PAGE_REQUEST_INVALID']);
    let r; try { r = await readExceptionsPage(call.deps.kv, pr); } catch (e) { return readFailure(call, e, 'The stored ledger could not be read; nothing is shown rather than a partial list.'); }
    if (r.status === 'NO_LEDGER') return ok(call, { available: false, text: NO_LEDGER_TEXT });
    if (r.status === 'CURSOR_INVALID') return bad(call, 'REQUEST_INVALID', [r.reason]);
    if (r.status === 'SNAPSHOT_CHANGED') return ok(call, { available: true, pageStatus: 'SNAPSHOT_CHANGED', pinned: snapshotDto(r.pinned), current: snapshotDto(r.current), text: 'The ledger was replaced by a newer evaluation while you were paging. Start again from the first page to see one consistent snapshot.' });
    return ok(call, { available: true, pageStatus: 'OK', snapshot: snapshotDto(r.snapshot), scope: r.scope, limit: r.limit, items: r.items.map((x) => itemDto(x, deliveryDto(r.delivery[x.identityKey]))), nextCursor: r.nextCursor, complete: r.complete, bucketsRead: r.bucketsRead });
  }
  let h; try { h = await readExceptionsHeadline(call.deps.kv, EXCEPTIONS_LIST_CAP); } catch (e) { return readFailure(call, e, 'The stored ledger could not be read in full; nothing is shown rather than a partial list.'); }
  if (!h) return ok(call, { available: false, text: NO_LEDGER_TEXT });
  const v = h.view; const items = v.actionable.map((x) => itemDto(x, deliveryDto(h.delivery[x.identityKey])));
  const incomplete = v.coverage.state !== 'COMPLETE' || v.coverage.unknownScopes.length > 0;
  return ok(call, {
    available: true, asOfUtc: v.asOfUtc, statement: v.statement, items, notShown: Math.max(0, h.actionableTotal - items.length), quiet: v.quiet, passing: v.passing, deliveryAvailable: true,
    snapshot: snapshotDto(h.snapshot), summary: { actionable: h.summary.actionable, escalated: h.summary.escalated, byGroup: h.summary.byGroup, bySeverity: h.summary.bySeverity, byState: h.summary.byState, byFinding: h.summary.byFinding, topProjects: h.summary.topProjects, projectsDistinct: h.summary.projectsDistinct, otherProjectsActionable: h.summary.otherProjectsActionable },
    paging: { detailAvailable: h.actionableTotal > items.length, maxLimit: PAGE_MAX_LIMIT, defaultLimit: PAGE_DEFAULT_LIMIT },
    coverage: { state: v.coverage.state, unknownScopes: [...v.coverage.unknownScopes], incomplete, text: incomplete ? `Coverage is ${v.coverage.state}: ${v.coverage.unknownScopes.length} scope(s) were not evaluated and are NOT counted as passing.` : 'Coverage of the latest run is COMPLETE for the controls FirstTry evaluates.' },
  });
};
/** A storage rate limit (KVS reads per minute) is not a corrupt ledger: say so and when to retry, so the caller waits instead of concluding the evidence is gone. */
const readFailure = (call: EnterpriseCall, e: unknown, text: string) => (isRateLimited(e) ? bad(call, 'RATE_LIMITED', [`Storage is busy; try again in ${Math.max(1, Math.min(60, Math.ceil(retryAfterOf(e) ?? 5)))} second(s). Nothing was changed.`]) : bad(call, 'LEDGER_UNAVAILABLE', [text]));
const NO_LEDGER_TEXT = 'No exceptions ledger has been stored yet. It is written by the optional scheduled step after a collection; nothing here means nothing was evaluated, not that nothing is wrong.';

/** The CURRENT viewer's authority: one central decision per capability for THIS request, never cached across calls; a lapsed licence leaves FREE capabilities only. */
const viewerOf = (call: EnterpriseCall, request: unknown): Viewer => {
  const base = async (c: Capability): Promise<AuthDecision> => { try { return await call.deps.authorize(c, request); } catch { return { allow: false, capability: c, reason: 'PERMISSION_CHECK_FAILED' }; } };
  const paid = !!call.authz && paidFeaturesAllowed({ state: call.authz.entitlement } as never);
  return { authorize: tierGatedViewer(base, paid) };
};
const statusText = (r: Exclude<ViewResult, { status: 'OK' }>): string => BRIEFING_TEXT[r.status] ?? 'The briefing could not be shown.';

const getBriefing: EnterpriseHandler = async (request, call) => {
  if (!noExtra(payloadOf(request), [])) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
  const store = createKvBriefingStore(call.deps.kv); const latest = await store.latest('admin');
  if (!latest) return ok(call, { status: 'NOT_FOUND', text: BRIEFING_TEXT.NOT_FOUND });
  const r = await viewBriefing(store, latest.briefingId, viewerOf(call, request));
  if (r.status !== 'OK') return ok(call, { status: r.status, text: statusText(r) });
  const v = r.view;
  return ok(call, { status: 'OK', briefing: { briefingId: v.briefingId, version: v.version, generatedAtUtc: v.generatedAtUtc, contentHash: v.contentHash, omittedForViewer: v.omittedForViewer, audience: v.audience.kind, sections: v.sections } });
};

const download: EnterpriseHandler = async (request, call) => {
  const p = payloadOf(request);
  if (!noExtra(p, ['briefingId']) || typeof p.briefingId !== 'string' || !BRIEFING_ID.test(p.briefingId)) return bad(call, 'REQUEST_INVALID', ['BRIEFING_ID_INVALID']);
  const r = await downloadBriefing(createKvBriefingStore(call.deps.kv), p.briefingId, viewerOf(call, request));
  const body = { kind: 'BRIEFING_DOWNLOADED', occurredAtUtc: at(call), subject: p.briefingId, outcome: r.status === 'OK' ? 'ALLOWED' : 'DENIED', reason: r.status };
  emit({ eventId: sha256Hex(canonicalJson(body)).slice(0, 32), occurredAtUtc: body.occurredAtUtc, kind: body.kind, actor: call.attribution?.persistable ? call.attribution.storedActor : NO_ACTOR, capability: 'VIEW_EVIDENCE', outcome: body.outcome as AuditEvent['outcome'], subjectRef: body.subject, evidenceContentHash: r.status === 'OK' ? r.view.contentHash : null, reasonCode: body.reason });
  if (r.status !== 'OK') return ok(call, { status: r.status, text: statusText(r) });
  return ok(call, { status: 'OK', filename: `${r.view.briefingId}.zip`, zipBase64: Buffer.from(r.zip).toString('base64'), sha256: createHash('sha256').update(r.zip).digest('hex'), files: Object.keys(r.files).sort(), omittedForViewer: r.view.omittedForViewer });
};

export const governanceViewsModule: EnterpriseResolverModule = {
  name: 'governance-views',
  resolvers: { ft_getExceptionsView_v1: exceptionsView, ft_getBriefing_v1: getBriefing, ft_downloadBriefing_v1: download },
  classification: {
    ft_getExceptionsView_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    ft_getBriefing_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    ft_downloadBriefing_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
  },
};
