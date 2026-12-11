/**
 * Paged export protocol: shared types and pure checks (NO node imports, so the same module can run in the browser assembler).
 *
 * A large evidence pack cannot travel in one resolver response (5 MB limit). The server (exportProtocol.ts) returns a PLAN (every file of the pack with its
 * size and SHA-256, and a page plan in which each page carries at most EXPORT_PAGE_RAW_BYTES_MAX raw bytes as file segments) and then the pages, one per
 * request. The assembler (exportAssembler.ts) verifies every segment hash, every page hash and the whole-pack hash before it produces the zip.
 *
 * Hash descriptors are plain strings (hashed with SHA-256 over their UTF-8 bytes by each side), so neither side needs a canonical JSON implementation.
 */
import { PLATFORM_LIMITS } from '../platformLimits';
export const EXPORT_PAGE_RAW_BYTES_MAX = 3_400_000;
export const EXPORT_RESPONSE_LIMIT_BYTES = PLATFORM_LIMITS.frontendResponseBytes;
export const EXPORT_PLAN_SCHEMA = 'firsttry-export-plan/1';
export const EXPORT_PAGE_SCHEMA = 'firsttry-export-page/1';
export const EXPORT_MAX_PAGES = 400;

export interface ExportFilePlan { path: string; bytes: number; sha256: string }
export interface ExportSegment { path: string; offset: number; length: number; sha256: string }
export interface ExportPagePlan { pageIndex: number; rawBytes: number; pageHash: string; segments: ExportSegment[] }
export interface ExportPlan {
  schema: typeof EXPORT_PLAN_SCHEMA;
  exportId: string;
  /** 5 = the verifiable evidence pack v5; 'SCOPED_EXTRACT_1' = a filtered extract of a delegated export (NOT a pack, see scopedExtract.ts). */
  packFormat: 5 | 'SCOPED_EXTRACT_1';
  pageMaxRawBytes: number;
  generatedAtUtc: string;
  runContentSha256: string;
  /** The pack's manifest.json as an object (also present as a file in `files`). */
  manifest: unknown;
  files: ExportFilePlan[];
  pages: ExportPagePlan[];
  totalBytes: number;
  /** SHA-256 over packDescriptor(files): the whole-pack hash. */
  packFilesHash: string;
  /** SHA-256 over planDescriptor(...): binds the file list, the page hashes and the page size. A page request names it. */
  planHash: string;
  notice: string;
}
export interface ExportPagePart { path: string; offset: number; length: number; sha256: string; dataBase64: string }
export interface ExportPageResponse { schema: typeof EXPORT_PAGE_SCHEMA; exportId: string; planHash: string; pageIndex: number; pageCount: number; pageHash: string; rawBytes: number; parts: ExportPagePart[] }
export interface ExportOpenRequest { runRef: string }
export interface ExportPageRequest { runRef: string; planHash: string; pageIndex: number }

export const EXPORT_NOTICE = 'The assembled pack proves integrity and internal consistency only when verified with its bundled verifier. It does not prove authorship, authenticity or any compliance status.';

export const segmentLine = (s: { path: string; offset: number; length: number; sha256: string }): string => `${s.path}\n${s.offset}\n${s.length}\n${s.sha256}`;
export const pageDescriptor = (pageIndex: number, segments: ReadonlyArray<{ path: string; offset: number; length: number; sha256: string }>): string => `ft.export-page@1\n${pageIndex}\n${segments.map(segmentLine).join('\n')}`;
export const packDescriptor = (files: ReadonlyArray<{ path: string; bytes: number; sha256: string }>): string => `ft.export-pack@1\n${files.map(f => `${f.path}\n${f.bytes}\n${f.sha256}`).join('\n')}`;
export const planDescriptor = (packFilesHash: string, pageHashes: readonly string[], pageMaxRawBytes: number): string => `ft.export-plan@1\n${pageMaxRawBytes}\n${packFilesHash}\n${pageHashes.join('\n')}`;

const HEX64 = /^[0-9a-f]{64}$/;
const SAFE_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

/** Structural self-consistency of a plan (no hashing): file list, page sizes, and exact coverage of every file by its segments. Returns error codes. */
export function checkPlanStructure(plan: unknown): string[] {
  const errors: string[] = [];
  const p = plan as Partial<ExportPlan> | null;
  if (!p || typeof p !== 'object') return ['PLAN_NOT_AN_OBJECT'];
  if (p.schema !== EXPORT_PLAN_SCHEMA) errors.push('PLAN_SCHEMA');
  if (p.packFormat !== 5 && p.packFormat !== 'SCOPED_EXTRACT_1') errors.push('PLAN_FORMAT');
  if (!Number.isInteger(p.pageMaxRawBytes) || (p.pageMaxRawBytes as number) < 1 || (p.pageMaxRawBytes as number) > EXPORT_PAGE_RAW_BYTES_MAX) errors.push('PLAN_PAGE_SIZE');
  for (const k of ['exportId', 'runContentSha256', 'packFilesHash', 'planHash'] as const) if (typeof p[k] !== 'string' || !(k === 'exportId' ? /^[0-9a-f]{32}$/.test(p[k] as string) : HEX64.test(p[k] as string))) errors.push(`PLAN_${k.toUpperCase()}`);
  if (!Array.isArray(p.files) || p.files.length === 0 || !Array.isArray(p.pages) || p.pages.length === 0 || p.pages.length > EXPORT_MAX_PAGES) return [...errors, 'PLAN_FILES_OR_PAGES'];
  const files = new Map<string, ExportFilePlan>(); let total = 0; let prev = '';
  for (const f of p.files) {
    if (!f || typeof f.path !== 'string' || !SAFE_PATH.test(f.path) || f.path.includes('..') || !Number.isInteger(f.bytes) || f.bytes < 0 || typeof f.sha256 !== 'string' || !HEX64.test(f.sha256)) { errors.push('PLAN_FILE_INVALID'); continue; }
    if (files.has(f.path)) errors.push('PLAN_FILE_DUPLICATE');
    if (f.path <= prev && prev !== '') errors.push('PLAN_FILES_NOT_SORTED');
    prev = f.path; files.set(f.path, f); total += f.bytes;
  }
  if (p.totalBytes !== total) errors.push('PLAN_TOTAL_BYTES');
  const covered = new Map<string, number>();
  p.pages.forEach((pg, i) => {
    if (!pg || pg.pageIndex !== i || !Array.isArray(pg.segments) || pg.segments.length === 0 || typeof pg.pageHash !== 'string' || !HEX64.test(pg.pageHash)) { errors.push('PLAN_PAGE_INVALID'); return; }
    let raw = 0;
    for (const s of pg.segments) {
      const f = files.get(s?.path);
      if (!f || !Number.isInteger(s.offset) || !Number.isInteger(s.length) || s.length < 1 || typeof s.sha256 !== 'string' || !HEX64.test(s.sha256)) { errors.push('PLAN_SEGMENT_INVALID'); continue; }
      if ((covered.get(s.path) ?? 0) !== s.offset) errors.push('PLAN_SEGMENT_NOT_CONTIGUOUS');
      covered.set(s.path, s.offset + s.length); raw += s.length;
      if (s.offset + s.length > f.bytes) errors.push('PLAN_SEGMENT_PAST_END');
    }
    if (pg.rawBytes !== raw) errors.push('PLAN_PAGE_RAW_BYTES');
    if (raw > (p.pageMaxRawBytes as number)) errors.push('PLAN_PAGE_TOO_LARGE');
  });
  for (const f of files.values()) if (f.bytes > 0 && covered.get(f.path) !== f.bytes) errors.push('PLAN_FILE_NOT_FULLY_COVERED');
  return [...new Set(errors)].sort();
}
