/**
 * Format 5 export from the admin gadget (R68 objective 4000): orchestrates the EXISTING registered export keys (ft_exportOpen_v1, ft_exportPage_v1) and the EXISTING client-side assembler
 * (domain/enterprise/reporting/exportAssembler: every page and segment is hash-checked before it is used, the zip is deterministic). This file adds no export logic: it opens the plan, hands the
 * assembler a page fetcher over the injected invoke, and returns the verified bytes or a plain message. Nothing is uploaded anywhere; the file stays on the administrator's computer, and its
 * contents can be verified offline with the shipped verifier (tools/verify_evidence_pack.mjs).
 */
import { assembleExport, type Hasher, type PageFetchResult } from '../../../domain/enterprise/reporting/exportAssembler';

export type InvokeFn = (key: string, payload: Record<string, unknown>) => Promise<any>;
export type ExportOutcome = { ok: true; bytes: Uint8Array; filename: string; sha256: string; fileCount: number } | { ok: false; message: string; retryable: boolean };
export const webHasher = (subtle: SubtleCrypto): Hasher => ({ sha256Hex: async (b: Uint8Array) => Array.from(new Uint8Array(await subtle.digest('SHA-256', b as unknown as ArrayBuffer))).map((x) => x.toString(16).padStart(2, '0')).join('') });
const say = (r: any, fallback: string): string => String((r && (r.nextStep ? `${String(r.reason ?? fallback)} ${String(r.nextStep)}` : r.reason ?? r.message)) || fallback).slice(0, 300);

/** `keys` (G20): the resolver keys of the paged export; default the administrator keys. The delegated auditor passes its own two keys (ft_auditorExportOpen_v1 / ft_auditorExportPage_v1): same protocol, same assembler, same verification. */
export const ADMIN_EXPORT_KEYS = Object.freeze({ open: 'ft_exportOpen_v1', page: 'ft_exportPage_v1' });
export async function runExport(i: { invoke: InvokeFn; runRef: string; hasher: Hasher; onProgress?: (text: string) => void; keys?: { open: string; page: string } }): Promise<ExportOutcome> {
  const keys = i.keys ?? ADMIN_EXPORT_KEYS;
  if (typeof i.runRef !== 'string' || !/^[A-Za-z0-9._-]{8,64}$/.test(i.runRef)) return { ok: false, message: 'There is no committed collection to export.', retryable: false };
  i.onProgress?.('Preparing the export plan...');
  const open = await i.invoke(keys.open, { runRef: i.runRef });
  if (!open || !open.ok) return { ok: false, message: say(open, 'The export could not be opened.'), retryable: !!(open && open.retryable) };
  const plan = open.data.plan ?? open.data;
  const out = await assembleExport({
    plan, hasher: i.hasher, maxAttemptsPerPage: 3,
    onProgress: (p) => i.onProgress?.(`Fetched and verified page ${p.fetchedPages} of ${p.totalPages}.`),
    fetchPage: async (q): Promise<PageFetchResult> => {
      const r = await i.invoke(keys.page, { runRef: i.runRef, planHash: q.planHash, pageIndex: q.pageIndex });
      return r && r.ok ? { ok: true, data: r.data } : { ok: false, code: String((r && (r.code ?? r.status)) ?? 'EXPORT_PAGE_FAILED'), message: r && r.nextStep ? String(r.nextStep) : undefined };
    },
  });
  if (out.status === 'REFUSED') return { ok: false, message: 'The export plan failed its integrity check. Nothing was downloaded.', retryable: false };
  if (out.status === 'INCOMPLETE') return { ok: false, message: `The export stopped at page ${out.failedPage + 1} (${out.code}). Nothing was downloaded; you can try again.`, retryable: out.retryable };
  return { ok: true, bytes: out.zip, filename: `firsttry-evidence-${i.runRef.slice(0, 16)}.zip`, sha256: await i.hasher.sha256Hex(out.zip), fileCount: out.fileCount };
}
