/**
 * Client-side assembler of a paged export (no node imports: the injected Hasher is crypto.subtle in a browser; the page fetcher is the only I/O).
 *
 * Verification order, nothing is skipped and nothing is produced early:
 *   1. the plan is structurally consistent, its whole-pack hash, page hashes and plan hash are recomputed;
 *   2. every received page names the same plan, carries exactly the planned segments, every segment's bytes hash to the planned SHA-256 and the page hash
 *      recomputes; a page that fails is never kept (it is fetched again, up to maxAttemptsPerPage, then reported);
 *   3. after the last page every file is reassembled and hashed against the plan, the whole-pack hash is recomputed, and only then is the zip built with
 *      the same deterministic writer as the server (sorted paths, fixed timestamps).
 * Resumable: the outcome of an interrupted run carries the verified pages; passing it back fetches only the missing pages. A state for another plan is discarded.
 * The result is a zip whose own bundled verifier still has to be run by the person who receives it: this module proves the transfer, not the content's meaning.
 */
import { makeDeterministicZip } from '../../../zip/deterministicZip';
import { checkPlanStructure, packDescriptor, pageDescriptor, planDescriptor, EXPORT_PAGE_SCHEMA, type ExportPageResponse, type ExportPlan } from './exportPlan';

export interface Hasher { sha256Hex(bytes: Uint8Array): Promise<string> }
export type PageFetchResult = { ok: true; data: ExportPageResponse; code?: undefined; message?: undefined } | { ok: false; code: string; message?: string; data?: undefined };
export type PageFetcher = (req: { planHash: string; pageIndex: number }) => Promise<PageFetchResult>;
export interface VerifiedPart { path: string; offset: number; bytes: Uint8Array }
export interface AssemblerState { planHash: string; pages: Record<number, VerifiedPart[]> }
export interface AssembleProgress { fetchedPages: number; totalPages: number; verifiedBytes: number }
export type AssembleOutcome =
  | { status: 'COMPLETE'; zip: Uint8Array; /** The pack's own coverage manifest (null when the plan has none): the caller states every section declared absent or unknown. */ coverageManifest: Uint8Array | null; fileCount: number; totalBytes: number; fetchCalls: number; stateDiscarded: boolean }
  | { status: 'INCOMPLETE'; state: AssemblerState; failedPage: number; code: string; detail: string | null; retryable: boolean; fetchCalls: number }
  | { status: 'REFUSED'; code: 'PLAN_INVALID'; errors: string[] };

export interface AssembleOptions { plan: ExportPlan; fetchPage: PageFetcher; hasher: Hasher; state?: AssemblerState | null; maxAttemptsPerPage?: number; onProgress?: (p: AssembleProgress) => void }

const utf8 = (s: string) => new TextEncoder().encode(s);
export const NON_RETRYABLE: ReadonlySet<string> = new Set(['NOT_AUTHORISED', 'EXPORT_SOURCE_UNAVAILABLE', 'EXPORT_NOT_COMMITTED', 'EXPORT_INPUT_REFUSED', 'EXPORT_PLAN_CHANGED', 'EXPORT_PAGE_OUT_OF_RANGE', 'EXPORT_INTEGRITY_FAILURE', 'EXPORT_TOO_LARGE', 'RAW_EXPIRED_UNDER_POLICY', 'EXPORT_LEGACY_RUN']);

export function base64ToBytes(s: string): Uint8Array {
  const bin = atob(s); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function planHashErrors(plan: ExportPlan, h: Hasher): Promise<string[]> {
  const errors = checkPlanStructure(plan);
  if (errors.length > 0) return errors;
  if (await h.sha256Hex(utf8(packDescriptor(plan.files))) !== plan.packFilesHash) errors.push('PLAN_PACK_HASH');
  for (const p of plan.pages) if (await h.sha256Hex(utf8(pageDescriptor(p.pageIndex, p.segments))) !== p.pageHash) errors.push('PLAN_PAGE_HASH');
  if (await h.sha256Hex(utf8(planDescriptor(plan.packFilesHash, plan.pages.map(p => p.pageHash), plan.pageMaxRawBytes))) !== plan.planHash) errors.push('PLAN_HASH');
  if (plan.exportId !== plan.planHash.slice(0, 32)) errors.push('PLAN_EXPORT_ID');
  return [...new Set(errors)].sort();
}

/** Verifies one response against the plan. Returns the verified parts or an error code; the response is never trusted for anything it merely states. */
export async function verifyPage(plan: ExportPlan, pageIndex: number, r: ExportPageResponse, h: Hasher): Promise<{ ok: true; parts: VerifiedPart[]; code?: undefined; detail?: undefined } | { ok: false; code: string; detail: string; parts?: undefined }> {
  const page = plan.pages[pageIndex];
  if (!r || r.schema !== EXPORT_PAGE_SCHEMA || r.planHash !== plan.planHash || r.pageIndex !== pageIndex || r.pageHash !== page.pageHash || r.pageCount !== plan.pages.length || r.rawBytes !== page.rawBytes) return { ok: false, code: 'PAGE_NOT_FOR_THIS_PLAN', detail: 'header differs' };
  if (!Array.isArray(r.parts) || r.parts.length !== page.segments.length) return { ok: false, code: 'PAGE_SEGMENTS_DIFFER', detail: 'segment count differs' };
  const parts: VerifiedPart[] = [];
  for (let i = 0; i < page.segments.length; i++) {
    const s = page.segments[i]; const p = r.parts[i];
    if (!p || p.path !== s.path || p.offset !== s.offset || p.length !== s.length || p.sha256 !== s.sha256 || typeof p.dataBase64 !== 'string') return { ok: false, code: 'PAGE_SEGMENTS_DIFFER', detail: s.path };
    let bytes: Uint8Array;
    try { bytes = base64ToBytes(p.dataBase64); } catch (e) { return { ok: false, code: 'PAGE_ENCODING_INVALID', detail: s.path }; }
    if (bytes.length !== s.length) return { ok: false, code: 'PAGE_SEGMENT_LENGTH_MISMATCH', detail: s.path };
    if (await h.sha256Hex(bytes) !== s.sha256) return { ok: false, code: 'PAGE_HASH_MISMATCH', detail: s.path };
    parts.push({ path: s.path, offset: s.offset, bytes });
  }
  if (await h.sha256Hex(utf8(pageDescriptor(pageIndex, parts.map((q, i) => ({ path: q.path, offset: q.offset, length: q.bytes.length, sha256: page.segments[i].sha256 }))))) !== page.pageHash) return { ok: false, code: 'PAGE_HASH_MISMATCH', detail: 'page descriptor' };
  return { ok: true, parts };
}

export async function assembleExport(o: AssembleOptions): Promise<AssembleOutcome> {
  const { plan, fetchPage, hasher } = o; const maxAttempts = Math.max(1, o.maxAttemptsPerPage ?? 3);
  const planErrors = await planHashErrors(plan, hasher);
  if (planErrors.length > 0) return { status: 'REFUSED', code: 'PLAN_INVALID', errors: planErrors };
  let discarded = false;
  let state: AssemblerState = o.state && o.state.planHash === plan.planHash ? { planHash: plan.planHash, pages: { ...o.state.pages } } : { planHash: plan.planHash, pages: {} };
  if (o.state && o.state.planHash !== plan.planHash) discarded = true;
  let calls = 0;
  const verifiedBytes = () => Object.values(state.pages).reduce((a, ps) => a + ps.reduce((b, q) => b + q.bytes.length, 0), 0);
  for (const page of plan.pages) {
    if (state.pages[page.pageIndex]) continue;
    let lastCode = 'FETCH_FAILED'; let lastDetail: string | null = null; let ok = false;
    for (let attempt = 1; attempt <= maxAttempts && !ok; attempt++) {
      calls++;
      let res: PageFetchResult;
      try { res = await fetchPage({ planHash: plan.planHash, pageIndex: page.pageIndex }); } catch (e) { lastCode = 'FETCH_THREW'; lastDetail = e instanceof Error ? e.name : 'error'; continue; }
      if (!res.ok) {
        lastCode = res.code; lastDetail = res.message ?? null;
        if (NON_RETRYABLE.has(res.code)) return { status: 'INCOMPLETE', state, failedPage: page.pageIndex, code: res.code, detail: lastDetail, retryable: false, fetchCalls: calls };
        continue;
      }
      const v = await verifyPage(plan, page.pageIndex, res.data, hasher);
      if (!v.ok) { lastCode = v.code; lastDetail = v.detail; continue; }
      state = { ...state, pages: { ...state.pages, [page.pageIndex]: v.parts } };
      ok = true;
      o.onProgress?.({ fetchedPages: Object.keys(state.pages).length, totalPages: plan.pages.length, verifiedBytes: verifiedBytes() });
    }
    if (!ok) return { status: 'INCOMPLETE', state, failedPage: page.pageIndex, code: lastCode, detail: lastDetail, retryable: true, fetchCalls: calls };
  }
  // Reassemble every file and compare with the plan before anything is built.
  const bodies = new Map<string, Uint8Array>();
  for (const f of plan.files) bodies.set(f.path, new Uint8Array(f.bytes));
  for (const page of plan.pages) for (const part of state.pages[page.pageIndex]) (bodies.get(part.path) as Uint8Array).set(part.bytes, part.offset);
  const hashes: string[] = [];
  for (const f of plan.files) {
    const got = await hasher.sha256Hex(bodies.get(f.path) as Uint8Array);
    if (got !== f.sha256) return { status: 'REFUSED', code: 'PLAN_INVALID', errors: [`FILE_HASH_MISMATCH:${f.path}`] };
    hashes.push(got);
  }
  if (await hasher.sha256Hex(utf8(packDescriptor(plan.files.map((f, i) => ({ path: f.path, bytes: (bodies.get(f.path) as Uint8Array).length, sha256: hashes[i] }))))) !== plan.packFilesHash) return { status: 'REFUSED', code: 'PLAN_INVALID', errors: ['PACK_HASH_MISMATCH'] };
  const zip = makeDeterministicZip(plan.files.map(f => ({ path: f.path, bytes: bodies.get(f.path) as Uint8Array })));
  return { status: 'COMPLETE', zip, coverageManifest: bodies.get('coverage-manifest.json') ?? null, fileCount: plan.files.length, totalBytes: plan.totalBytes, fetchCalls: calls, stateDiscarded: discarded };
}
