/**
 * Multipart export (R66 integration E1; BROWSER-SAFE: no node imports, the injected Hasher is crypto.subtle). A pack too large to hold as ONE blob is delivered as
 *
 *   pack-index.json      schema firsttry-pack-index/1: the plan identity (plan hash, whole-pack hash, run content hash) and, for every part, its name, size, SHA-256 and the
 *                        files it carries (path, bytes, SHA-256 from the verified plan), sealed by `indexSha256`;
 *   part-0001.zip ...    deterministic zips of whole files (a file is never split across parts; a file larger than the part size is a part of its own).
 * The union of the files of all parts is exactly the file list of the format 5 pack plan; extracting the parts into one folder gives the pack (the bundled verifier
 * reads a single zip: the folder is re-zipped by the person, or each part is checked by its recorded hash here). Nothing here claims authorship or compliance.
 *
 * Process (nothing is produced early, nothing partial is ever returned as a result):
 *   1. the plan is verified (structure, whole-pack hash, page hashes, plan hash: the same checks as the single-zip assembler);
 *   2. parts are built in order; a part needs the pages that hold segments of its files; every page response is verified against the plan (exportAssembler.verifyPage)
 *      and cached for the next part; every reassembled file is hashed against the plan before it is zipped; the part zip is hashed;
 *   3. only when every part exists is the index written. An interrupted run returns INCOMPLETE with a state (parts already built); passing it back re-verifies each kept
 *      part by its hash and builds only the missing ones, fetching only the pages those parts need. A state of another plan or part size is discarded.
 * `verifyMultipart` checks delivered files against the index and names every MISSING and every CORRUPT part; `stateFromParts` turns the intact ones into a resume state.
 */
import { makeDeterministicZip } from '../../../zip/deterministicZip';
import { EXPORT_NOTICE, type ExportFilePlan, type ExportPlan } from './exportPlan';
import { NON_RETRYABLE, planHashErrors, verifyPage, type Hasher, type PageFetcher, type PageFetchResult, type VerifiedPart } from './exportAssembler';

export const PACK_INDEX_SCHEMA = 'firsttry-pack-index/1';
export const PACK_INDEX_FILE = 'pack-index.json';
export const PART_MAX_BYTES_MIN = 10_000;
export const PART_MAX_BYTES_MAX = 64 * 1024 * 1024;
export const PART_MAX_BYTES_DEFAULT = 8 * 1024 * 1024;
const PAGE_CACHE_SIZE = 3;
const HEX64 = /^[0-9a-f]{64}$/;
const PART_NAME = /^part-\d{4}\.zip$/;

export interface MultipartPart { name: string; bytes: number; sha256: string; files: ExportFilePlan[] }
export interface PackIndex {
  schema: typeof PACK_INDEX_SCHEMA; exportId: string; planHash: string; packFilesHash: string; runContentSha256: string; partMaxBytes: number;
  fileCount: number; totalBytes: number; parts: MultipartPart[]; notice: string; indexSha256: string;
}
/** A part before it is built: no size or hash of the zip yet. */
export interface PlannedPart { name: string; files: ExportFilePlan[] }
export interface MultipartState { planHash: string; partMaxBytes: number; parts: Record<string, { sha256: string; zip: Uint8Array }> }
export interface BuiltPart { name: string; zip: Uint8Array; sha256: string }

export type MultipartOutcome =
  | { status: 'COMPLETE'; index: PackIndex; indexJson: Uint8Array; parts: BuiltPart[]; fetchCalls: number; stateDiscarded: boolean }
  | { status: 'INCOMPLETE'; state: MultipartState; failedPart: string; failedPage: number | null; code: string; detail: string | null; retryable: boolean; fetchCalls: number }
  | { status: 'REFUSED'; code: 'PLAN_INVALID' | 'PART_SIZE_INVALID'; errors: string[] };

const utf8 = (s: string) => new TextEncoder().encode(s);
export const partName = (i: number): string => `part-${String(i + 1).padStart(4, '0')}.zip`;

/** Pure, deterministic partition of the plan files (already sorted by path) into parts: greedy, files whole, a larger-than-part file alone. */
export function planParts(plan: ExportPlan, partMaxBytes: number): PlannedPart[] {
  const parts: PlannedPart[] = []; let cur: ExportFilePlan[] = []; let curBytes = 0;
  const flush = () => { if (cur.length > 0) { parts.push({ name: partName(parts.length), files: cur }); cur = []; curBytes = 0; } };
  for (const f of plan.files) {
    if (cur.length > 0 && curBytes + f.bytes > partMaxBytes) flush();
    cur.push({ path: f.path, bytes: f.bytes, sha256: f.sha256 }); curBytes += f.bytes;
    if (curBytes >= partMaxBytes) flush();
  }
  flush();
  return parts;
}

/** The text the index hash covers (plain, so each side hashes it without a canonical JSON implementation). */
export const indexDescriptor = (i: Pick<PackIndex, 'planHash' | 'packFilesHash' | 'runContentSha256' | 'partMaxBytes' | 'parts'>): string =>
  `ft.pack-index@1\n${i.planHash}\n${i.packFilesHash}\n${i.runContentSha256}\n${i.partMaxBytes}\n${i.parts.map(p => `${p.name}\n${p.bytes}\n${p.sha256}\n${p.files.map(f => `${f.path}|${f.bytes}|${f.sha256}`).join(',')}`).join('\n')}`;

const orderedIndex = (i: PackIndex): PackIndex => ({
  schema: i.schema, exportId: i.exportId, planHash: i.planHash, packFilesHash: i.packFilesHash, runContentSha256: i.runContentSha256, partMaxBytes: i.partMaxBytes,
  fileCount: i.fileCount, totalBytes: i.totalBytes, parts: i.parts.map(p => ({ name: p.name, bytes: p.bytes, sha256: p.sha256, files: p.files.map(f => ({ path: f.path, bytes: f.bytes, sha256: f.sha256 })) })), notice: i.notice, indexSha256: i.indexSha256,
});

/** Structural and hash consistency of an index (returns error codes; empty = consistent). Does not look at any part. */
export async function verifyPackIndex(index: unknown, h: Hasher): Promise<string[]> {
  const e: string[] = []; const i = index as Partial<PackIndex> | null;
  if (!i || typeof i !== 'object') return ['INDEX_NOT_AN_OBJECT'];
  if (i.schema !== PACK_INDEX_SCHEMA) e.push('INDEX_SCHEMA');
  for (const k of ['planHash', 'packFilesHash', 'runContentSha256', 'indexSha256'] as const) if (typeof i[k] !== 'string' || !HEX64.test(i[k] as string)) e.push(`INDEX_${k.toUpperCase()}`);
  if (typeof i.exportId !== 'string' || !/^[0-9a-f]{32}$/.test(i.exportId) || (typeof i.planHash === 'string' && i.exportId !== i.planHash.slice(0, 32))) e.push('INDEX_EXPORT_ID');
  if (!Number.isInteger(i.partMaxBytes) || (i.partMaxBytes as number) < PART_MAX_BYTES_MIN || (i.partMaxBytes as number) > PART_MAX_BYTES_MAX) e.push('INDEX_PART_SIZE');
  if (!Array.isArray(i.parts) || i.parts.length === 0) return [...new Set([...e, 'INDEX_PARTS'])].sort();
  let files = 0; let total = 0; const seen = new Set<string>();
  i.parts.forEach((p, idx) => {
    if (!p || p.name !== partName(idx) || !PART_NAME.test(String(p.name))) { e.push('INDEX_PART_NAME'); return; }
    if (!Number.isInteger(p.bytes) || p.bytes < 1 || typeof p.sha256 !== 'string' || !HEX64.test(p.sha256) || !Array.isArray(p.files) || p.files.length === 0) { e.push('INDEX_PART_INVALID'); return; }
    for (const f of p.files) {
      if (!f || typeof f.path !== 'string' || !Number.isInteger(f.bytes) || f.bytes < 0 || typeof f.sha256 !== 'string' || !HEX64.test(f.sha256)) { e.push('INDEX_FILE_INVALID'); continue; }
      if (seen.has(f.path)) e.push('INDEX_FILE_DUPLICATE');
      seen.add(f.path); files++; total += f.bytes;
    }
  });
  if (i.fileCount !== files) e.push('INDEX_FILE_COUNT');
  if (i.totalBytes !== total) e.push('INDEX_TOTAL_BYTES');
  if (e.length === 0 && await h.sha256Hex(utf8(indexDescriptor(i as PackIndex))) !== i.indexSha256) e.push('INDEX_HASH');
  return [...new Set(e)].sort();
}

export interface AssembleMultipartOptions { plan: ExportPlan; fetchPage: PageFetcher; hasher: Hasher; partMaxBytes?: number; state?: MultipartState | null; maxAttemptsPerPage?: number; onProgress?: (p: { partsDone: number; partsTotal: number }) => void }

export async function assembleMultipart(o: AssembleMultipartOptions): Promise<MultipartOutcome> {
  const { plan, fetchPage, hasher } = o; const partMax = o.partMaxBytes ?? PART_MAX_BYTES_DEFAULT; const maxAttempts = Math.max(1, o.maxAttemptsPerPage ?? 3);
  if (!Number.isInteger(partMax) || partMax < PART_MAX_BYTES_MIN || partMax > PART_MAX_BYTES_MAX) return { status: 'REFUSED', code: 'PART_SIZE_INVALID', errors: ['PART_SIZE_OUT_OF_RANGE'] };
  const planErrors = await planHashErrors(plan, hasher);
  if (planErrors.length > 0) return { status: 'REFUSED', code: 'PLAN_INVALID', errors: planErrors };
  const planned = planParts(plan, partMax);
  const stale = !!o.state && (o.state.planHash !== plan.planHash || o.state.partMaxBytes !== partMax);
  const built = new Map<string, BuiltPart>();
  // A kept part is trusted only after its bytes hash again to the hash recorded WHEN it was built (a state held in memory or storage can be altered).
  if (o.state && !stale) for (const [name, p] of Object.entries(o.state.parts)) if (planned.some(x => x.name === name) && await hasher.sha256Hex(p.zip) === p.sha256) built.set(name, { name, zip: p.zip, sha256: p.sha256 });
  const stateOf = (): MultipartState => ({ planHash: plan.planHash, partMaxBytes: partMax, parts: Object.fromEntries([...built.values()].map(p => [p.name, { sha256: p.sha256, zip: p.zip }])) });

  const segmentsOf = new Map<string, number[]>();    // path -> page indexes holding its segments
  plan.pages.forEach(pg => pg.segments.forEach(s => { const l = segmentsOf.get(s.path) ?? []; if (!l.includes(pg.pageIndex)) l.push(pg.pageIndex); segmentsOf.set(s.path, l); }));
  const cache = new Map<number, VerifiedPart[]>(); let calls = 0;
  type Fail = { code: string; detail: string | null; retryable: boolean; page: number };
  async function page(i: number): Promise<{ parts: VerifiedPart[]; fail?: undefined } | { fail: Fail; parts?: undefined }> {
    const hit = cache.get(i); if (hit) { cache.delete(i); cache.set(i, hit); return { parts: hit }; }
    let code = 'FETCH_FAILED'; let detail: string | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      calls++;
      let res: PageFetchResult;
      try { res = await fetchPage({ planHash: plan.planHash, pageIndex: i }); } catch (e) { code = 'FETCH_THREW'; detail = e instanceof Error ? e.name : 'error'; continue; }
      if (!res.ok) { code = res.code; detail = res.message ?? null; if (NON_RETRYABLE.has(res.code)) return { fail: { code, detail, retryable: false, page: i } }; continue; }
      const v = await verifyPage(plan, i, res.data, hasher);
      if (!v.ok) { code = v.code; detail = v.detail; continue; }
      cache.set(i, v.parts); while (cache.size > PAGE_CACHE_SIZE) cache.delete(cache.keys().next().value as number);
      return { parts: v.parts };
    }
    return { fail: { code, detail, retryable: true, page: i } };
  }

  for (const part of planned) {
    if (built.has(part.name)) continue;
    const files: Array<{ path: string; bytes: Uint8Array }> = [];
    for (const f of part.files) {
      const body = new Uint8Array(f.bytes);
      for (const pi of segmentsOf.get(f.path) ?? []) {
        const r = await page(pi);
        if (r.fail) return { status: 'INCOMPLETE', state: stateOf(), failedPart: part.name, failedPage: r.fail.page, code: r.fail.code, detail: r.fail.detail, retryable: r.fail.retryable, fetchCalls: calls };
        for (const seg of r.parts) if (seg.path === f.path) body.set(seg.bytes, seg.offset);
      }
      if (await hasher.sha256Hex(body) !== f.sha256) return { status: 'INCOMPLETE', state: stateOf(), failedPart: part.name, failedPage: null, code: 'FILE_HASH_MISMATCH', detail: f.path, retryable: true, fetchCalls: calls };
      files.push({ path: f.path, bytes: body });
    }
    const zip = makeDeterministicZip(files);
    built.set(part.name, { name: part.name, zip, sha256: await hasher.sha256Hex(zip) });
    o.onProgress?.({ partsDone: built.size, partsTotal: planned.length });
  }

  const parts: MultipartPart[] = planned.map(p => { const b = built.get(p.name) as BuiltPart; return { name: p.name, bytes: b.zip.length, sha256: b.sha256, files: p.files }; });
  const draft: PackIndex = { schema: PACK_INDEX_SCHEMA, exportId: plan.exportId, planHash: plan.planHash, packFilesHash: plan.packFilesHash, runContentSha256: plan.runContentSha256, partMaxBytes: partMax, fileCount: plan.files.length, totalBytes: plan.totalBytes, parts, notice: EXPORT_NOTICE, indexSha256: '' };
  const index = orderedIndex({ ...draft, indexSha256: await hasher.sha256Hex(utf8(indexDescriptor(draft))) });
  return { status: 'COMPLETE', index, indexJson: utf8(JSON.stringify(index)), parts: planned.map(p => built.get(p.name) as BuiltPart), fetchCalls: calls, stateDiscarded: stale };
}

export type MultipartVerdict =
  | { status: 'VERIFIED'; missing: []; corrupt: []; indexErrors: [] }
  | { status: 'INCOMPLETE' | 'CORRUPT'; missing: string[]; corrupt: string[]; indexErrors: [] }
  | { status: 'INDEX_INVALID'; missing: []; corrupt: []; indexErrors: string[] };

function parseIndex(indexJson: Uint8Array): PackIndex | null {
  try { const v = JSON.parse(new TextDecoder().decode(indexJson)); return v && typeof v === 'object' && !Array.isArray(v) ? (v as PackIndex) : null; } catch (e) { return null; }
}

/** Checks delivered files against the index: the index itself, then every part by size and SHA-256. Names each missing and each corrupt part. Extra files are ignored. */
export async function verifyMultipart(o: { indexJson: Uint8Array; parts: Readonly<Record<string, Uint8Array | undefined>>; hasher: Hasher }): Promise<MultipartVerdict> {
  const index = parseIndex(o.indexJson);
  if (!index) return { status: 'INDEX_INVALID', missing: [], corrupt: [], indexErrors: ['INDEX_NOT_JSON'] };
  const errs = await verifyPackIndex(index, o.hasher);
  if (errs.length > 0) return { status: 'INDEX_INVALID', missing: [], corrupt: [], indexErrors: errs };
  const missing: string[] = []; const corrupt: string[] = [];
  for (const p of index.parts) {
    const got = o.parts[p.name];
    if (got === undefined) { missing.push(p.name); continue; }
    if (got.length !== p.bytes || await o.hasher.sha256Hex(got) !== p.sha256) corrupt.push(p.name);
  }
  if (missing.length === 0 && corrupt.length === 0) return { status: 'VERIFIED', missing: [], corrupt: [], indexErrors: [] };
  return { status: corrupt.length > 0 ? 'CORRUPT' : 'INCOMPLETE', missing, corrupt, indexErrors: [] };
}

/** A resume state holding only the parts that verify against the index (a missing or corrupt part is simply absent, so resuming builds it again). */
export async function stateFromParts(o: { index: PackIndex; parts: Readonly<Record<string, Uint8Array | undefined>>; hasher: Hasher }): Promise<MultipartState> {
  const parts: MultipartState['parts'] = {};
  for (const p of o.index.parts) { const got = o.parts[p.name]; if (got !== undefined && got.length === p.bytes && await o.hasher.sha256Hex(got) === p.sha256) parts[p.name] = { sha256: p.sha256, zip: got }; }
  return { planHash: o.index.planHash, partMaxBytes: o.index.partMaxBytes, parts };
}
