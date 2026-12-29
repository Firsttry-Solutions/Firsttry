/**
 * Server side of the paged export protocol (pure given an injected source, clock and authorisation decision; no ambient state).
 *
 *   exportOpen(deps, request)  -> plan: manifest + file list + page plan (each page <= 3.4 MB raw, per-page hashes, whole-pack hash)
 *   exportPage(deps, request)  -> one page: its file segments as base64 with SHA-256 per segment; the response is checked against the response limit
 *
 * Rules:
 *  - Authorisation is decided by the caller from verified server context and passed in as an AuthDecision; EXPORT_EVIDENCE is required on EVERY call and
 *    nothing is read from the source before an ALLOW.
 *  - Stateless: a page is derived from the committed manifests again on every request. The plan hash in the request must equal the plan hash derived now,
 *    otherwise EXPORT_PLAN_CHANGED (the client restarts; a pack is never assembled from two different derivations).
 *  - Only COMMITTED runs are exportable. A run that is not committed, or whose chunks expired (raw evidence has a 90-day class), is EXPORT_SOURCE_UNAVAILABLE
 *    or EXPORT_NOT_COMMITTED; no partial pack is ever offered. Each chunk is checked against its manifest hash before it leaves the server.
 *  - The source's PackContext must be stable for the export session (for example derived from the committed job); a different value changes the plan hash.
 * Not done here: transport of the zip, storage, download. The assembler (exportAssembler.ts) verifies and builds the zip.
 */
import { sha256Hex } from '../canonical';
import type { ApiEnvelope, AuditEvent, AuthDecision, Clock } from '../sharedContracts';
import { NO_ACTOR, type ActorRef } from '../actorRef';
import { RETENTION_STATE_TEXT } from '../retention';
import type { AsyncChunkReader } from '../shardedEvidence';
import { planPackV5, type PackV5Input, type PackV5Plan } from './packFormat5';
import { sha256 } from '../../../export/evidencePack';
import {
  EXPORT_NOTICE, EXPORT_PAGE_RAW_BYTES_MAX, EXPORT_PAGE_SCHEMA, EXPORT_PLAN_SCHEMA, EXPORT_RESPONSE_LIMIT_BYTES, EXPORT_MAX_PAGES, packDescriptor, pageDescriptor, planDescriptor,
  type ExportFilePlan, type ExportOpenRequest, type ExportPagePart, type ExportPagePlan, type ExportPageRequest, type ExportPageResponse, type ExportPlan, type ExportSegment,
} from './exportPlan';

export type ExportErrorCode =
  | 'NOT_AUTHORISED' | 'EXPORT_REQUEST_INVALID' | 'EXPORT_SOURCE_UNAVAILABLE' | 'EXPORT_NOT_COMMITTED' | 'EXPORT_INPUT_REFUSED' | 'EXPORT_PLAN_CHANGED'
  | 'EXPORT_PAGE_OUT_OF_RANGE' | 'EXPORT_INTEGRITY_FAILURE' | 'EXPORT_RESPONSE_TOO_LARGE' | 'EXPORT_TOO_LARGE'
  /** R66 E1 (additive): the raw chunks passed their retention class (wording is RETENTION_STATE_TEXT exactly) / the run is a legacy single-value snapshot (the shipped format 4 export serves it). */
  | 'RAW_EXPIRED_UNDER_POLICY' | 'EXPORT_LEGACY_RUN';
const MESSAGES: Record<ExportErrorCode, string> = {
  NOT_AUTHORISED: 'The export is not permitted.',
  EXPORT_REQUEST_INVALID: 'The export request is malformed.',
  EXPORT_SOURCE_UNAVAILABLE: 'The evidence for this run is no longer available. No partial pack is offered.',
  EXPORT_NOT_COMMITTED: 'Only committed evidence can be exported.',
  EXPORT_INPUT_REFUSED: 'The evidence for this run failed the export checks. No pack is offered.',
  EXPORT_PLAN_CHANGED: 'The export plan changed since it was opened. Open the export again.',
  EXPORT_PAGE_OUT_OF_RANGE: 'The requested page does not exist.',
  EXPORT_INTEGRITY_FAILURE: 'A stored chunk did not match its recorded hash. No pack is offered.',
  EXPORT_RESPONSE_TOO_LARGE: 'The page would exceed the response limit.',
  EXPORT_TOO_LARGE: 'The pack needs more pages than the protocol allows.',
  RAW_EXPIRED_UNDER_POLICY: RETENTION_STATE_TEXT.RAW_EXPIRED_UNDER_POLICY,
  EXPORT_LEGACY_RUN: 'This snapshot was collected before the enterprise format. It is exported with the existing evidence pack export, which is unchanged.',
};

export type SourceFailureCode = 'EXPORT_SOURCE_UNAVAILABLE' | 'EXPORT_NOT_COMMITTED' | 'EXPORT_LEGACY_RUN' | 'RAW_EXPIRED_UNDER_POLICY';
export type SourceLoad = { ok: true; input: PackV5Input; /** Non-fatal facts the source observed while loading (for example KEY_HISTORY_NOT_RECORDED). */ diagnostics?: string[]; code?: undefined; detail?: undefined } | { ok: false; code: SourceFailureCode; detail?: string[]; input?: undefined };
/** Why a chunk the manifest lists is not stored: it passed the raw retention class (not an incident) or it is missing within the window (a fault). */
export type MissingWhy = 'RAW_EXPIRED_UNDER_POLICY' | 'UNEXPECTED_MISSING_EVIDENCE';
export interface ExportSource {
  /**
   * Loads the committed manifests, the format 4 evidence document and the enterprise inputs for `runRef`. `presence: false` (a page call): the plan is rebuilt but the stored pieces are not read to prove
   * they are all still there (the open call did that; each page reads, and checks, its own pieces before they leave the server).
   */
  load(runRef: string, o?: { readonly presence?: boolean }): Promise<SourceLoad>;
  chunks: AsyncChunkReader;
  /** Optional: classifies a chunk that is missing at page time. Without it a missing chunk is EXPORT_SOURCE_UNAVAILABLE. */
  whyMissing?(runRef: string, datasetId: string, index: number): Promise<MissingWhy>;
}
export interface ExportDeps { source: ExportSource; clock: Clock; auth: AuthDecision; /** S1b: server-derived disclosure check for the loaded run (reader class + run authority). Absent only in unit doubles; every resolver wiring supplies it. Returns a refusal reason or null. */ disclosure?: (manifests: ReadonlyArray<{ readonly collectionContext?: unknown; readonly dataset?: { readonly datasetKind?: unknown } }>) => string | null; pageMaxRawBytes?: number; responseLimitBytes?: number; /** Pseudonymous actor for the audit event; absent => NO_ACTOR (no identifier is ever written). */ actor?: ActorRef }

/** `audit` is carried by every result of exportOpen / exportPage (data, not a log line: the caller persists or forwards it). */
export type ExportResult<T> = ApiEnvelope<T> & { detail?: string[]; audit?: AuditEvent };
const iso = (c: Clock) => new Date(c.nowMs()).toISOString();
const err = (d: ExportDeps, code: ExportErrorCode, detail?: string[]): ExportResult<never> => ({ ok: false, code, message: MESSAGES[code], generatedAtUtc: iso(d.clock), ...(detail ? { detail } : {}) });
const ok = <T>(d: ExportDeps, data: T): ExportResult<T> => ({ ok: true, data, generatedAtUtc: iso(d.clock) });

const RUN_REF = /^[A-Za-z0-9._:-]{8,128}$/;
const authorised = (a: AuthDecision): boolean => !!a && a.allow === true && a.capability === 'EXPORT_EVIDENCE';

interface Derived { plan: ExportPlan; pack: PackV5Plan; textOf: Map<string, Buffer> }

/** Greedy deterministic page packing. A file that fits is never split; a file larger than a page is cut into page-sized segments. */
export function packPages(files: ReadonlyArray<ExportFilePlan>, sliceSha: (path: string, offset: number, length: number) => string, max: number): ExportPagePlan[] {
  const pages: Array<{ segments: ExportSegment[]; raw: number }> = [];
  let cur: { segments: ExportSegment[]; raw: number } = { segments: [], raw: 0 };
  const flush = () => { if (cur.segments.length > 0) { pages.push(cur); cur = { segments: [], raw: 0 }; } };
  const add = (path: string, offset: number, length: number, sha: string) => { cur.segments.push({ path, offset, length, sha256: sha }); cur.raw += length; };
  for (const f of files) {
    if (f.bytes === 0) continue;
    if (f.bytes <= max) {
      if (cur.raw + f.bytes > max) flush();
      add(f.path, 0, f.bytes, f.sha256);
    } else {
      flush();
      for (let off = 0; off < f.bytes; off += max) { const len = Math.min(max, f.bytes - off); if (cur.raw + len > max) flush(); add(f.path, off, len, sliceSha(f.path, off, len)); }
    }
  }
  flush();
  return pages.map((p, i) => ({ pageIndex: i, rawBytes: p.raw, segments: p.segments, pageHash: sha256Hex(pageDescriptor(i, p.segments)) }));
}

function derive(d: ExportDeps, input: PackV5Input): { ok: true; value: Derived; errors?: undefined } | { ok: false; errors: string[]; value?: undefined } {
  const planned = planPackV5(input);
  if (!planned.ok) return { ok: false, errors: planned.errors };
  const pack = planned.value; const max = d.pageMaxRawBytes ?? EXPORT_PAGE_RAW_BYTES_MAX;
  const files: ExportFilePlan[] = [
    ...Object.keys(pack.files).map(path => ({ path, bytes: pack.files[path].length, sha256: sha256(pack.files[path]) })),
    ...pack.chunkFiles.map(c => ({ path: c.path, bytes: c.bytes, sha256: c.sha256 })),
  ].sort((a, b) => (a.path < b.path ? -1 : 1));
  // A chunk is read lazily, so its segment hashes cannot be derived without reading it: a chunk file larger than a page is refused explicitly (the real page size is 3.4 MB, a chunk at most 192 KiB).
  if (pack.chunkFiles.some(c => c.bytes > max)) return { ok: false, errors: ['CHUNK_LARGER_THAN_PAGE'] };
  const pages = packPages(files, (path, off, len) => sha256(pack.files[path].subarray(off, off + len)), max);
  if (pages.length > EXPORT_MAX_PAGES) return { ok: false, errors: ['EXPORT_TOO_LARGE'] };
  const packFilesHash = sha256Hex(packDescriptor(files));
  const planHash = sha256Hex(planDescriptor(packFilesHash, pages.map(p => p.pageHash), max));
  const plan: ExportPlan = {
    schema: EXPORT_PLAN_SCHEMA, exportId: planHash.slice(0, 32), packFormat: 5, pageMaxRawBytes: max, generatedAtUtc: input.ctx.generatedAtUtc, runContentSha256: pack.runContentHash,
    manifest: pack.manifest, files, pages, totalBytes: files.reduce((a, f) => a + f.bytes, 0), packFilesHash, planHash, notice: EXPORT_NOTICE,
  };
  return { ok: true, value: { plan, pack, textOf: new Map(Object.entries(pack.files)) } };
}

async function loadAndDerive(d: ExportDeps, runRef: unknown, presence: boolean): Promise<{ ok: true; value: Derived; result?: undefined } | { ok: false; result: ExportResult<never>; value?: undefined }> {
  if (!authorised(d.auth)) return { ok: false, result: err(d, 'NOT_AUTHORISED') };
  if (typeof runRef !== 'string' || !RUN_REF.test(runRef)) return { ok: false, result: err(d, 'EXPORT_REQUEST_INVALID') };
  const loaded = await d.source.load(runRef, { presence });
  if (!loaded.ok) return { ok: false, result: err(d, loaded.code, loaded.detail) };
  if (d.disclosure && d.disclosure(loaded.input.manifests as never) !== null) return { ok: false, result: err(d, 'NOT_AUTHORISED') };   // S1b: authority is never a grant; refusal reveals nothing about the run
  const r = derive(d, loaded.input);
  if (!r.ok) {
    if (r.errors.includes('EXPORT_TOO_LARGE')) return { ok: false, result: err(d, 'EXPORT_TOO_LARGE') };
    return { ok: false, result: err(d, r.errors.some(e => e.startsWith('JOB_NOT_COMMITTED') || e === 'JOB_NOT_PRESENTABLE_AS_COMMITTED_EVIDENCE') ? 'EXPORT_NOT_COMMITTED' : 'EXPORT_INPUT_REFUSED', r.errors) };
  }
  return { ok: true, value: r.value };
}

function withAudit<T>(d: ExportDeps, kind: 'EXPORT_OPENED' | 'EXPORT_PAGE_SERVED', runRef: unknown, r: ExportResult<T>, contentHash: string | null): ExportResult<T> {
  const occurredAtUtc = iso(d.clock);
  const code: string | null = 'code' in r && typeof r.code === 'string' ? r.code : null;
  const denied = code === 'NOT_AUTHORISED';
  const subjectRef = !denied && typeof runRef === 'string' && RUN_REF.test(runRef) ? runRef : null;   // a denied caller's input is never echoed
  const outcome: AuditEvent['outcome'] = r.ok ? 'ALLOWED' : denied ? 'DENIED' : 'FAILED';
  const reasonCode = r.ok ? null : code;
  const body = `${kind}\n${subjectRef ?? ''}\n${outcome}\n${reasonCode ?? ''}\n${contentHash ?? ''}\n${occurredAtUtc}`;
  const audit: AuditEvent = { eventId: `ev_${sha256Hex(body).slice(0, 32)}`, occurredAtUtc, kind, actor: d.actor ?? NO_ACTOR, capability: 'EXPORT_EVIDENCE', outcome, subjectRef, evidenceContentHash: contentHash, reasonCode };
  return { ...r, audit };
}

export async function exportOpen(d: ExportDeps, req: ExportOpenRequest): Promise<ExportResult<ExportPlan>> {
  const r = await loadAndDerive(d, req?.runRef, true);
  const res = r.ok ? ok(d, r.value.plan) : r.result;
  return withAudit(d, 'EXPORT_OPENED', req?.runRef, res, res.ok ? res.data.runContentSha256 : null);
}

const b64 = (b: Uint8Array): string => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('base64');

export async function exportPage(d: ExportDeps, req: ExportPageRequest): Promise<ExportResult<ExportPageResponse>> {
  return withAudit(d, 'EXPORT_PAGE_SERVED', req?.runRef, await servePage(d, req), null);
}

async function servePage(d: ExportDeps, req: ExportPageRequest): Promise<ExportResult<ExportPageResponse>> {
  if (!authorised(d.auth)) return err(d, 'NOT_AUTHORISED');
  if (!req || typeof req.planHash !== 'string' || !/^[0-9a-f]{64}$/.test(req.planHash) || !Number.isInteger(req.pageIndex) || req.pageIndex < 0) return err(d, 'EXPORT_REQUEST_INVALID');
  const r = await loadAndDerive(d, req.runRef, false);
  if (!r.ok) return r.result;
  const { plan, pack } = r.value;
  if (plan.planHash !== req.planHash) return err(d, 'EXPORT_PLAN_CHANGED');
  const page = plan.pages[req.pageIndex];
  if (!page) return err(d, 'EXPORT_PAGE_OUT_OF_RANGE');
  const chunkByPath = new Map(pack.chunkFiles.map(c => [c.path, c]));
  const cache = new Map<string, Buffer>();
  const parts: ExportPagePart[] = [];
  for (const s of page.segments) {
    let whole = pack.files[s.path] as Buffer | undefined;
    if (!whole) {
      const c = chunkByPath.get(s.path) as NonNullable<ReturnType<typeof chunkByPath.get>>;
      if (!cache.has(s.path)) {
        const text = await d.source.chunks.readChunk(c.datasetId, c.index, c.sha256);
        if (text === null || text === undefined) {
          const why: MissingWhy = d.source.whyMissing ? await d.source.whyMissing(req.runRef, c.datasetId, c.index) : 'UNEXPECTED_MISSING_EVIDENCE';
          return why === 'RAW_EXPIRED_UNDER_POLICY' ? err(d, 'RAW_EXPIRED_UNDER_POLICY') : err(d, 'EXPORT_SOURCE_UNAVAILABLE', ['UNEXPECTED_MISSING_EVIDENCE']);
        }
        const buf = Buffer.from(text, 'utf8');
        if (buf.length !== c.bytes || sha256(buf) !== c.sha256) return err(d, 'EXPORT_INTEGRITY_FAILURE', [s.path]);
        cache.set(s.path, buf);
      }
      whole = cache.get(s.path) as Buffer;
    }
    const bytes = whole.subarray(s.offset, s.offset + s.length);
    if (sha256(bytes) !== s.sha256) return err(d, 'EXPORT_INTEGRITY_FAILURE', [s.path]);
    parts.push({ path: s.path, offset: s.offset, length: s.length, sha256: s.sha256, dataBase64: b64(bytes) });
  }
  const data: ExportPageResponse = { schema: EXPORT_PAGE_SCHEMA, exportId: plan.exportId, planHash: plan.planHash, pageIndex: page.pageIndex, pageCount: plan.pages.length, pageHash: page.pageHash, rawBytes: page.rawBytes, parts };
  const out = ok(d, data);
  if (Buffer.byteLength(JSON.stringify(out), 'utf8') > (d.responseLimitBytes ?? EXPORT_RESPONSE_LIMIT_BYTES)) return err(d, 'EXPORT_RESPONSE_TOO_LARGE');
  return out;
}
