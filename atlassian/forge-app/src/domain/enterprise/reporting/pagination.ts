/**
 * Bounded retrieval: cursor pagination for the lists behind the governance dashboard (risks, campaigns, decisions, exceptions, remediation, audit history).
 *
 *  - Page<T> is the shared contract (sharedContracts.ts). Every list function returns at most `limit` items, 1..MAX_PAGE_LIMIT (default 25). A limit outside
 *    that range is REFUSED (LIMIT_INVALID), never clamped silently. An input larger than MAX_SCAN_ITEMS is refused (SCAN_LIMIT_EXCEEDED): callers filter first.
 *  - Stable total order: the declared sort key per kind, then the item id ascending. The order never depends on the order of the input.
 *  - Seek cursors: the cursor holds the sort key of the LAST item returned, not an offset. A page therefore starts strictly after that key, so an item inserted
 *    or deleted between two requests is neither repeated nor skipped; a new item that sorts before the cursor is simply not part of the walk in progress.
 *  - A cursor is opaque, carries a checksum (corruption detection, not authenticity) and is bound to its list kind and to a hash of the filter: reusing it for
 *    another list or another filter is refused. A cursor grants nothing: authorisation is decided separately, on the server, for every request.
 *  - Rows are DTOs for the UI: no account identifier, name or e-mail; actors appear only as pack-local labels.
 */
import { contentHashOf, sha256Hex } from '../canonical';
import { MAX_PAGE_LIMIT, type Page, type PageRequest } from '../sharedContracts';
import type { EvidenceRef } from '../evidenceRef';
import type { RiskStatus } from '../exceptionStatus';
import type { FindingState } from '../../../resolvers/findingLifecycle';

export const DEFAULT_PAGE_LIMIT = 25;
export const MAX_SCAN_ITEMS = 50_000;
export const MAX_CURSOR_LENGTH = 2048;
export type PageKind = 'RISKS' | 'CAMPAIGNS' | 'DECISIONS' | 'EXCEPTIONS' | 'REMEDIATION' | 'AUDIT_HISTORY';
export type PageErrorCode = 'LIMIT_INVALID' | 'CURSOR_INVALID' | 'CURSOR_KIND_MISMATCH' | 'CURSOR_FILTER_MISMATCH' | 'SCAN_LIMIT_EXCEEDED';
export type PageResult<T> = { ok: true; page: Page<T>; code?: undefined } | { ok: false; code: PageErrorCode; page?: undefined };
export type KeyPart = string | number;
export interface ListSpec<T> { kind: PageKind; key: (item: T) => readonly KeyPart[]; directions: readonly ('asc' | 'desc')[]; id: (item: T) => string }
export type RequestedPage = Partial<PageRequest> | PageRequest;

// ---- cursor ---------------------------------------------------------------------------------------------------------------------------------------

const checksum = (k: string, f: string, a: readonly KeyPart[]) => sha256Hex(`ft.cursor@1|${k}|${f}|${JSON.stringify(a)}`).slice(0, 16);
export const encodeCursor = (kind: PageKind, filterHash: string, after: readonly KeyPart[]): string =>
  Buffer.from(JSON.stringify({ v: 1, k: kind, f: filterHash, a: after, c: checksum(kind, filterHash, after) }), 'utf8').toString('base64url');

export function decodeCursor(cursor: unknown, kind: PageKind, filterHash: string): { ok: true; after: KeyPart[]; code?: undefined } | { ok: false; code: PageErrorCode; after?: undefined } {
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(cursor)) return { ok: false, code: 'CURSOR_INVALID' };
  let v: any;
  try { v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')); } catch (e) { return { ok: false, code: 'CURSOR_INVALID' }; }
  if (!v || typeof v !== 'object' || v.v !== 1 || typeof v.k !== 'string' || typeof v.f !== 'string' || typeof v.c !== 'string' || !Array.isArray(v.a) || v.a.length < 2 || v.a.length > 8 || !v.a.every((x: unknown) => (typeof x === 'string' && x.length <= 256) || (typeof x === 'number' && Number.isFinite(x)))) return { ok: false, code: 'CURSOR_INVALID' };
  if (v.c !== checksum(v.k, v.f, v.a)) return { ok: false, code: 'CURSOR_INVALID' };
  if (v.k !== kind) return { ok: false, code: 'CURSOR_KIND_MISMATCH' };
  if (v.f !== filterHash) return { ok: false, code: 'CURSOR_FILTER_MISMATCH' };
  return { ok: true, after: v.a };
}

export const filterHashOf = (filter: unknown): string => contentHashOf(filter ?? {}).slice(0, 16);

// ---- pagination -----------------------------------------------------------------------------------------------------------------------------------

function compareTuples(a: readonly KeyPart[], b: readonly KeyPart[], dirs: readonly ('asc' | 'desc')[]): number {
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
    if (c !== 0) return (dirs[i] ?? 'asc') === 'desc' ? -c : c;
  }
  return 0;
}

export function paginate<T>(all: readonly T[], req: RequestedPage, spec: ListSpec<T>, filter: { hash: string }): PageResult<T> {
  const limit = req?.limit === undefined ? DEFAULT_PAGE_LIMIT : req.limit;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) return { ok: false, code: 'LIMIT_INVALID' };
  if (!Array.isArray(all) || all.length > MAX_SCAN_ITEMS) return { ok: false, code: 'SCAN_LIMIT_EXCEEDED' };
  let after: KeyPart[] | null = null;
  if (req?.cursor !== null && req?.cursor !== undefined) {
    const d = decodeCursor(req.cursor, spec.kind, filter.hash);
    if (!d.ok) return { ok: false, code: d.code };
    if (d.after.length !== spec.directions.length + 1) return { ok: false, code: 'CURSOR_INVALID' };
    after = d.after;
  }
  const dirs = [...spec.directions, 'asc' as const];
  const keyed = all.map(item => ({ item, key: [...spec.key(item), spec.id(item)] as KeyPart[] })).sort((p, q) => compareTuples(p.key, q.key, dirs));
  let start = 0;
  if (after) { start = keyed.length; for (let i = 0; i < keyed.length; i++) if (compareTuples(keyed[i].key, after, dirs) > 0) { start = i; break; } }
  const slice = keyed.slice(start, start + limit);
  const more = start + limit < keyed.length;
  return { ok: true, page: { items: slice.map(s => s.item), nextCursor: more ? encodeCursor(spec.kind, filter.hash, slice[slice.length - 1].key) : null, total: keyed.length, truncated: more } };
}

// ---- row DTOs and list functions ------------------------------------------------------------------------------------------------------------------

export interface EvidenceKey { snapshotId: string; contentHash: string }
export type Severity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
export const SEVERITY_ORDER: readonly Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO'];

export interface RiskRowDto { riskId: string; findingId: string; projectId: string; severity: Severity; status: RiskStatus; firstSeenUtc: string; lastSeenUtc: string; snapshotsPresent: number; evidence: EvidenceKey }
export type CampaignState = 'PLANNED' | 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
export interface CampaignRowDto { campaignId: string; title: string; state: CampaignState; startsAtUtc: string; dueAtUtc: string; itemsTotal: number; itemsDecided: number; itemsApproved: number; scopeProjectCount: number; evidence: EvidenceKey }
export type DecisionKind = 'ACCEPT_RISK' | 'PLAN_REMEDIATION' | 'FALSE_POSITIVE' | 'DEFER';
export interface DecisionRowDto { recordId: string; campaignId: string; findingId: string; projectId: string; decision: DecisionKind; decidedAtUtc: string; approvalState: 'PENDING' | 'APPROVED' | 'REJECTED'; actorLabel: string | null; evidence: EvidenceKey }
export interface ExceptionRowDto { exceptionId: string; findingId: string; projectId: string; acceptedAtUtc: string; expiresAtUtc: string; evidence: EvidenceKey }
export type RemediationStatus = 'PLANNED' | 'IN_PROGRESS' | 'DONE_UNVERIFIED' | 'ABANDONED';
export interface RemediationRowDto { remediationId: string; findingId: string; projectId: string; plannedForUtc: string; status: RemediationStatus; verification: { state: FindingState; evidence: EvidenceRef } | null; evidence: EvidenceKey }
export interface AuditRowDto { eventId: string; occurredAtUtc: string; kind: string; outcome: 'ALLOWED' | 'DENIED' | 'FAILED'; actorLabel: string | null; capability: string | null; subjectRef: string | null; reasonCode: string | null }

const CAMPAIGN_RANK: Record<CampaignState, number> = { ACTIVE: 0, PLANNED: 1, COMPLETED: 2, CANCELLED: 3 };
export const RISK_SPEC: ListSpec<RiskRowDto> = { kind: 'RISKS', key: r => [SEVERITY_ORDER.indexOf(r.severity), r.lastSeenUtc], directions: ['asc', 'desc'], id: r => r.riskId };
export const CAMPAIGN_SPEC: ListSpec<CampaignRowDto> = { kind: 'CAMPAIGNS', key: c => [CAMPAIGN_RANK[c.state], c.dueAtUtc], directions: ['asc', 'asc'], id: c => c.campaignId };
export const DECISION_SPEC: ListSpec<DecisionRowDto> = { kind: 'DECISIONS', key: d => [d.decidedAtUtc], directions: ['desc'], id: d => d.recordId };
export const EXCEPTION_SPEC: ListSpec<ExceptionRowDto> = { kind: 'EXCEPTIONS', key: e => [e.expiresAtUtc], directions: ['asc'], id: e => e.exceptionId };
export const REMEDIATION_SPEC: ListSpec<RemediationRowDto> = { kind: 'REMEDIATION', key: r => [r.plannedForUtc], directions: ['asc'], id: r => r.remediationId };
export const AUDIT_SPEC: ListSpec<AuditRowDto> = { kind: 'AUDIT_HISTORY', key: a => [a.occurredAtUtc], directions: ['desc'], id: a => a.eventId };

const pageWith = <T>(rows: readonly T[], req: RequestedPage, spec: ListSpec<T>, filter: object, pass: (r: T) => boolean): PageResult<T> => {
  if (!Array.isArray(rows) || rows.length > MAX_SCAN_ITEMS) return { ok: false, code: 'SCAN_LIMIT_EXCEEDED' };
  return paginate(rows.filter(pass), req, spec, { hash: filterHashOf(filter) });
};

export const pageRisks = (rows: readonly RiskRowDto[], req: RequestedPage, f: { status?: RiskStatus; severity?: Severity } = {}) => pageWith(rows, req, RISK_SPEC, f, r => (!f.status || r.status === f.status) && (!f.severity || r.severity === f.severity));
export const pageCampaigns = (rows: readonly CampaignRowDto[], req: RequestedPage, f: { state?: CampaignState } = {}) => pageWith(rows, req, CAMPAIGN_SPEC, f, r => !f.state || r.state === f.state);
export const pageDecisions = (rows: readonly DecisionRowDto[], req: RequestedPage, f: { campaignId?: string; decision?: DecisionKind } = {}) => pageWith(rows, req, DECISION_SPEC, f, r => (!f.campaignId || r.campaignId === f.campaignId) && (!f.decision || r.decision === f.decision));
export const pageExceptions = (rows: readonly ExceptionRowDto[], req: RequestedPage, f: { expiresBeforeUtc?: string } = {}) => pageWith(rows, req, EXCEPTION_SPEC, f, r => !f.expiresBeforeUtc || r.expiresAtUtc < f.expiresBeforeUtc);
export const pageRemediation = (rows: readonly RemediationRowDto[], req: RequestedPage, f: { status?: RemediationStatus } = {}) => pageWith(rows, req, REMEDIATION_SPEC, f, r => !f.status || r.status === f.status);
export const pageAuditHistory = (rows: readonly AuditRowDto[], req: RequestedPage, f: { fromUtc?: string; toUtc?: string; outcome?: AuditRowDto['outcome'] } = {}) =>
  pageWith(rows, req, AUDIT_SPEC, f, r => (!f.fromUtc || r.occurredAtUtc >= f.fromUtc) && (!f.toUtc || r.occurredAtUtc <= f.toUtc) && (!f.outcome || r.outcome === f.outcome));
