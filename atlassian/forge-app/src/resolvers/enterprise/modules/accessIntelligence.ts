/**
 * accessIntelligenceModule (R77 AI-1..AI-5). Administrator-only READS of already stored, verified committed evidence: no Jira call, no collection, no write, no new scope, no account identifier.
 *
 *  ft_getEffectiveAccess_v1      ADMIN VIEW_EVIDENCE   {lens:'PROJECT',key} | {lens:'GROUP',group} | {lens:'GROUPS',groups[<=20]} [,cursor]   grant paths per project / group / named group set, paged; what is not evaluated is stated.
 *  ft_getAccessAsOf_v1           ADMIN VIEW_EVIDENCE   {key, date:'YYYY-MM-DD'}                      project access on a UTC day from the nearest retained collections, with coverage, gap and verdict.
 *  ft_compareAccessConfig_v1     ADMIN VIEW_EVIDENCE   {} | {fromRunId,toRunId} [,offset]            access-relevant configuration before/after (existing drift engine), paged, attribution slot per change.
 *  ft_getUtilisationReview_v1    ADMIN VIEW_EVIDENCE   {}                                           account counts (active/inactive/type) over retained collections; last-active, seats and cost UNKNOWN.
 *  ft_getAccessCoverage_v1       ADMIN VIEW_EVIDENCE   {}                                           which layers of effective access were evaluated / partly read / not collected / not read, and whether retained collections are comparable (XP07/F03/F06/G17).
 *  ft_exportAccessIntelligence_v1 ADMIN EXPORT_EVIDENCE {view:'ACCESS'|'ASOF'|'COMPARE'|'UTILISATION'|'COVERAGE', ...that view's arguments}              hash-bound text and JSON document of one view (existing evidence only).
 */
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';
import { accessAsOf, compareAccessRuns, effectiveAccess, utilisationReview, accessCoverage, COMPARE_PAGE, MAX_COMPARE_ITEMS } from '../../../infra/enterprise/accessIntelService';
import { validateGroupNames, type LensQuery } from '../../../domain/enterprise/access/accessIntelligence';
import { dayOf } from '../../../domain/enterprise/access/pointInTime';
import { accessAsOfDisplay, accessChangeDisplay, accessMatrixDisplay, accessCoverageDisplay, utilisationDisplay } from '../../../domain/enterprise/access/display';
import { displayToText, withFallbackDisclosure } from '../../../domain/enterprise/inventory/display';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import { NO_ACTOR } from '../../../domain/enterprise/actorRef';
import type { AuditEvent } from '../../../domain/enterprise/sharedContracts';

type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall) => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });
const KEY = /^[A-Za-z][A-Za-z0-9_]{1,9}$/;
const RUN_ID = /^[A-Za-z0-9._:-]{8,100}$/;
const only = (p: Json, allowed: readonly string[]) => Object.keys(p).every((k) => allowed.includes(k));
const emit = (e: AuditEvent) => console.log(JSON.stringify({ marker: '[FT_ENTERPRISE_AUDIT]', eventId: e.eventId, kind: e.kind, outcome: e.outcome, capability: e.capability, reasonCode: e.reasonCode, subjectRef: e.subjectRef }));

type Parsed<T> = { ok: true; value: T } | { ok: false; reasons: string[] };
function parseLens(p: Json): Parsed<{ q: LensQuery; cursor: unknown }> {
  if (!only(p, ['lens', 'key', 'group', 'groups', 'cursor'])) return { ok: false, reasons: ['REQUEST_UNKNOWN_FIELD'] };
  if (p.cursor !== undefined && typeof p.cursor !== 'string') return { ok: false, reasons: ['CURSOR_INVALID'] };
  if (p.lens === 'PROJECT') { if (typeof p.key !== 'string' || !KEY.test(p.key) || p.group !== undefined || p.groups !== undefined) return { ok: false, reasons: ['PROJECT_KEY_INVALID'] }; return { ok: true, value: { q: { lens: 'PROJECT', key: p.key }, cursor: p.cursor } }; }
  if (p.lens === 'GROUP') { const v = validateGroupNames([p.group]); if (!v.ok || p.key !== undefined || p.groups !== undefined) return { ok: false, reasons: ['GROUP_NAME_INVALID'] }; return { ok: true, value: { q: { lens: 'GROUP', names: [v.names[0]] }, cursor: p.cursor } }; }
  if (p.lens === 'GROUPS') { const v = validateGroupNames(p.groups); if (!v.ok || p.key !== undefined || p.group !== undefined) return { ok: false, reasons: ['GROUP_NAMES_INVALID'] }; return { ok: true, value: { q: { lens: 'GROUPS', names: v.names }, cursor: p.cursor } }; }
  return { ok: false, reasons: ['LENS_INVALID'] };
}
function parseAsOf(p: Json, nowMs: number): Parsed<{ key: string; day: NonNullable<ReturnType<typeof dayOf>> }> {
  if (!only(p, ['key', 'date'])) return { ok: false, reasons: ['REQUEST_UNKNOWN_FIELD'] };
  if (typeof p.key !== 'string' || !KEY.test(p.key)) return { ok: false, reasons: ['PROJECT_KEY_INVALID'] };
  const day = dayOf(p.date); if (!day) return { ok: false, reasons: ['DATE_INVALID'] };
  if (day.startMs > nowMs) return { ok: false, reasons: ['DATE_IN_FUTURE'] };
  return { ok: true, value: { key: p.key, day } };
}
function parseCompare(p: Json): Parsed<{ from: string | null; to: string | null; offset: number }> {
  if (!only(p, ['fromRunId', 'toRunId', 'offset'])) return { ok: false, reasons: ['REQUEST_UNKNOWN_FIELD'] };
  const both = p.fromRunId !== undefined || p.toRunId !== undefined;
  if (both && (typeof p.fromRunId !== 'string' || typeof p.toRunId !== 'string' || !RUN_ID.test(p.fromRunId) || !RUN_ID.test(p.toRunId))) return { ok: false, reasons: ['RUN_ID_INVALID'] };
  if (both && p.fromRunId === p.toRunId) return { ok: false, reasons: ['RUN_IDS_EQUAL'] };
  if (p.offset !== undefined && (!Number.isInteger(p.offset) || (p.offset as number) < 0 || (p.offset as number) > MAX_COMPARE_ITEMS || (p.offset as number) % COMPARE_PAGE !== 0)) return { ok: false, reasons: ['OFFSET_INVALID'] };
  return { ok: true, value: { from: both ? (p.fromRunId as string) : null, to: both ? (p.toRunId as string) : null, offset: (p.offset as number | undefined) ?? 0 } };
}

export function createAccessIntelligenceModule(): EnterpriseResolverModule {
  const viewAccess = async (c: EnterpriseCall, p: Json, all: boolean) => { const l = parseLens(p); if ('reasons' in l) return { err: l.reasons }; const r = await effectiveAccess(c.deps.kv, l.value.q, l.value.cursor, all); return { data: withFallbackDisclosure({ ...r, display: accessMatrixDisplay(r) }, c.deps.clock.nowMs()) }; };
  const viewAsOf = async (c: EnterpriseCall, p: Json) => { const l = parseAsOf(p, c.deps.clock.nowMs()); if ('reasons' in l) return { err: l.reasons }; const r = await accessAsOf(c.deps.kv, l.value.key, l.value.day, c.deps.clock.nowMs()); return { data: withFallbackDisclosure({ ...r, display: accessAsOfDisplay(r) }, c.deps.clock.nowMs()) }; };
  const viewCompare = async (c: EnterpriseCall, p: Json) => { const l = parseCompare(p); if ('reasons' in l) return { err: l.reasons }; const r = await compareAccessRuns(c.deps.kv, { fromRunId: l.value.from, toRunId: l.value.to }, l.value.offset, at(c)); return { data: withFallbackDisclosure({ ...r, display: accessChangeDisplay(r) }, c.deps.clock.nowMs()) }; };
  const viewUtil = async (c: EnterpriseCall, p: Json) => { if (Object.keys(p).length > 0) return { err: ['REQUEST_UNKNOWN_FIELD'] }; const r = await utilisationReview(c.deps.kv); return { data: withFallbackDisclosure({ ...r, display: utilisationDisplay(r) }, c.deps.clock.nowMs()) }; };
  const viewCoverage = async (c: EnterpriseCall, p: Json) => { if (Object.keys(p).some((k) => k !== 'offset')) return { err: ['REQUEST_UNKNOWN_FIELD'] }; if (p.offset !== undefined && !(typeof p.offset === 'number' && Number.isInteger(p.offset) && p.offset >= 0 && p.offset <= 100000)) return { err: ['REQUEST_INVALID'] }; const r = await accessCoverage(c.deps.kv, typeof p.offset === 'number' ? p.offset : 0); return { data: withFallbackDisclosure({ ...r, display: accessCoverageDisplay(r) }, c.deps.clock.nowMs()) }; };
  const wrap = (f: (c: EnterpriseCall, p: Json) => Promise<{ err: string[] } | { data: unknown }>): EnterpriseHandler => async (request, call) => { const r = await f(call, payloadOf(request)); return 'err' in r ? bad(call, 'REQUEST_INVALID', r.err) : ok(call, r.data); };

  const exportView: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request); const { view, ...rest } = p;
    const r = view === 'ACCESS' ? await viewAccess(call, rest, true) : view === 'ASOF' ? await viewAsOf(call, rest) : view === 'COMPARE' ? await viewCompare(call, rest) : view === 'UTILISATION' ? await viewUtil(call, rest) : view === 'COVERAGE' ? await viewCoverage(call, rest) : { err: ['VIEW_INVALID'] };
    if ('err' in r) return bad(call, 'REQUEST_INVALID', r.err);
    const d = r.data as { status?: string; series?: unknown[]; display: ReturnType<typeof accessMatrixDisplay> };
    // Only a view that actually holds stored evidence is exported; a refusal, a missing collection or an unusable pair is not turned into a document.
    const exportable = view === 'COVERAGE' ? d.status === 'OK' : view === 'UTILISATION' ? (d.series?.length ?? 0) > 0 : view === 'ASOF' ? d.status === 'OK' : ['EVALUATED', 'PARTIAL', 'COMPARED'].includes(String(d.status));
    if (!exportable) return bad(call, 'NOTHING_TO_EXPORT', [String((d as { reason?: string }).reason ?? d.status ?? 'NO_EVIDENCE')]);
    const body = { schema: 'ft.access-intelligence-export@1', view, generatedAtUtc: at(call), request: rest, result: d };
    const contentHash = sha256Hex(canonicalJson(body));
    const occurredAtUtc = at(call); const eventId = sha256Hex(canonicalJson({ kind: 'ACCESS_INTELLIGENCE_EXPORTED', occurredAtUtc, view, contentHash })).slice(0, 32);
    emit({ eventId, occurredAtUtc, kind: 'ACCESS_INTELLIGENCE_EXPORTED', actor: NO_ACTOR, capability: 'EXPORT_EVIDENCE', outcome: 'ALLOWED', subjectRef: contentHash.slice(0, 16), evidenceContentHash: null, reasonCode: 'EXPORTED' });
    const text = `${displayToText(d.display)}\n\nContent hash (SHA-256 of the JSON document body): ${contentHash}\nThis is a read of stored collections. It is not a certification and not a backup.\n`;
    return ok(call, { document: { ...body, contentHash }, text, filename: `firsttry-access-${String(view).toLowerCase()}-${contentHash.slice(0, 12)}`, auditEventIds: [eventId] });
  };

  return {
    name: 'access-intelligence',
    resolvers: { ft_getEffectiveAccess_v1: wrap((c, p) => viewAccess(c, p, false)), ft_getAccessAsOf_v1: wrap(viewAsOf), ft_compareAccessConfig_v1: wrap(viewCompare), ft_getUtilisationReview_v1: wrap(viewUtil), ft_getAccessCoverage_v1: wrap(viewCoverage), ft_exportAccessIntelligence_v1: exportView },
    classification: {
      ft_getEffectiveAccess_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getAccessAsOf_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_compareAccessConfig_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_getUtilisationReview_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_getAccessCoverage_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_exportAccessIntelligence_v1: { class: 'ADMIN', capability: 'EXPORT_EVIDENCE' },
    },
  };
}
export const accessIntelligenceModule: EnterpriseResolverModule = createAccessIntelligenceModule();
