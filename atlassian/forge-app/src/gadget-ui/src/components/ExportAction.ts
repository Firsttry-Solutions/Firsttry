/**
 * Format 5 export from the admin gadget (R68 objective 4000): orchestrates the EXISTING registered export keys (ft_exportOpen_v1, ft_exportPage_v1) and the EXISTING client-side assembler
 * (domain/enterprise/reporting/exportAssembler: every page and segment is hash-checked before it is used, the zip is deterministic). This file adds no export logic: it opens the plan, hands the
 * assembler a page fetcher over the injected invoke, and returns the verified bytes or a plain message. Nothing is uploaded anywhere; the file stays on the administrator's computer, and its
 * contents can be verified offline with the shipped verifier (tools/verify_evidence_pack.mjs).
 */
import { COMPARISON_NOT_INCLUDED } from '../../../domain/enterprise/reporting/comparisonNotice';
import { assembleExport, type Hasher, type PageFetchResult } from '../../../domain/enterprise/reporting/exportAssembler';

export type InvokeFn = (key: string, payload: Record<string, unknown>) => Promise<any>;
export type Omission = { id: string; status: string; reason: string };
export type ExportOutcome = { ok: true; bytes: Uint8Array; filename: string; sha256: string; fileCount: number; omitted: Omission[] } | { ok: false; message: string; retryable: boolean };
export const webHasher = (subtle: SubtleCrypto): Hasher => ({ sha256Hex: async (b: Uint8Array) => Array.from(new Uint8Array(await subtle.digest('SHA-256', b as unknown as ArrayBuffer))).map((x) => x.toString(16).padStart(2, '0')).join('') });
/** Sections the pack's own coverage manifest declares ABSENT or UNKNOWN. A manifest that is missing or unreadable is itself reported (UNKNOWN), never treated as complete. */
export function omissionsOf(manifest: Uint8Array | null): Omission[] {
  try {
    if (manifest === null) throw new Error('none');
    const cm = JSON.parse(new TextDecoder().decode(manifest));
    if (!cm || !Array.isArray(cm.sections)) throw new Error('shape');
    return cm.sections.filter((x: any) => x && (x.status === 'ABSENT' || x.status === 'UNKNOWN')).map((x: any) => ({ id: String(x.id), status: String(x.status), reason: String(x.reason ?? '') }));
  } catch { return [{ id: 'coverage-manifest', status: 'UNKNOWN', reason: 'COVERAGE_MANIFEST_MISSING_OR_UNREADABLE' }]; }
}
/** The sentence shown after a download when the pack leaves something out; empty when nothing is declared absent or unknown. */
export function omissionNotice(o: readonly Omission[]): string {
  if (o.length === 0) return '';
  const cmp = o.filter((x) => x.reason === COMPARISON_NOT_INCLUDED), rest = o.filter((x) => x.reason !== COMPARISON_NOT_INCLUDED);
  const list = rest.length === 0 ? '' : ` ${rest.map((x) => `${x.id} (${x.reason || x.status})`).join(', ')} ${rest.length === 1 ? 'is' : 'are'} not included, and the pack says so itself in its coverage manifest. Do not treat it as complete evidence for ${rest.length === 1 ? 'that section' : 'those sections'}.`;
  return ` This pack is NOT complete.${list}${cmp.length > 0 ? ` ${COMPARISON_NOT_INCLUDED}` : ''}`;
}
const say = (r: any, fallback: string): string => String((r && (r.nextStep ? `${String(r.reason ?? fallback)} ${String(r.nextStep)}` : r.reason ?? r.message)) || fallback).slice(0, 300);

/** Item 7: a named storage-read pause (code KV_READ_BUDGET, with the time to resume) is retried by the gadget itself, BOUNDED (at most MAX_PAUSES pauses per export, each wait at most MAX_WAIT_MS) and VISIBLE (every wait is announced with its number and the time it ends). Past the bound the export ends with a plain message and retryable=true; nothing is hidden or retried silently. The same function is used by the test rig. */
export const MAX_PAUSES = 40; export const MAX_WAIT_MS = 70_000;
export interface PauseEnv { sleep?: (ms: number) => Promise<void>; now?: () => number; onProgress?: (text: string) => void; state?: { pauses: number } }
export async function invokeWithPause(invoke: InvokeFn, key: string, payload: Record<string, unknown>, env: PauseEnv = {}): Promise<any> {
  const sleep = env.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))); const now = env.now ?? (() => Date.now()); const state = env.state ?? { pauses: 0 };
  for (;;) {
    const r = await invoke(key, payload);
    if (!(r && r.ok === false && r.code === 'KV_READ_BUDGET' && typeof r.resumeAfterMs === 'number')) return r;
    if (state.pauses >= MAX_PAUSES) return { ...r, retryable: true, reason: `The export waited ${MAX_PAUSES} times for FirstTry's own storage read allowance (KV_READ_BUDGET) and stopped. Nothing was downloaded; try again later.` };
    state.pauses++; const wait = Math.min(MAX_WAIT_MS, Math.max(1_000, r.resumeAfterMs - now() + 1_000));
    env.onProgress?.(`Waiting ${Math.ceil(wait / 1000)} s for FirstTry's storage read allowance to renew (pause ${state.pauses} of at most ${MAX_PAUSES}, KV_READ_BUDGET).`);
    await sleep(wait);
  }
}

/** `keys` (G20): the resolver keys of the paged export; default the administrator keys. The delegated auditor passes its own two keys (ft_auditorExportOpen_v1 / ft_auditorExportPage_v1): same protocol, same assembler, same verification. */
export const ADMIN_EXPORT_KEYS = Object.freeze({ open: 'ft_exportOpen_v1', page: 'ft_exportPage_v1' });
export async function runExport(i: { invoke: InvokeFn; runRef: string; hasher: Hasher; onProgress?: (text: string) => void; keys?: { open: string; page: string }; sleep?: (ms: number) => Promise<void>; now?: () => number }): Promise<ExportOutcome> {
  const keys = i.keys ?? ADMIN_EXPORT_KEYS; const pauseEnv: PauseEnv = { sleep: i.sleep, now: i.now, onProgress: i.onProgress, state: { pauses: 0 } };
  if (typeof i.runRef !== 'string' || !/^[A-Za-z0-9._-]{8,64}$/.test(i.runRef)) return { ok: false, message: 'There is no committed collection to export.', retryable: false };
  i.onProgress?.('Preparing the export plan...');
  const open = await invokeWithPause(i.invoke, keys.open, { runRef: i.runRef }, pauseEnv);
  if (!open || !open.ok) return { ok: false, message: say(open, 'The export could not be opened.'), retryable: !!(open && open.retryable) };
  const plan = open.data.plan ?? open.data;
  const out = await assembleExport({
    plan, hasher: i.hasher, maxAttemptsPerPage: 3,
    onProgress: (p) => i.onProgress?.(`Fetched and verified page ${p.fetchedPages} of ${p.totalPages}.`),
    fetchPage: async (q): Promise<PageFetchResult> => {
      const r = await invokeWithPause(i.invoke, keys.page, { runRef: i.runRef, planHash: q.planHash, pageIndex: q.pageIndex }, pauseEnv);
      return r && r.ok ? { ok: true, data: r.data } : { ok: false, code: String((r && (r.code ?? r.status)) ?? 'EXPORT_PAGE_FAILED'), message: r && r.nextStep ? String(r.nextStep) : undefined };
    },
  });
  if (out.status === 'REFUSED') return { ok: false, message: 'The export plan failed its integrity check. Nothing was downloaded.', retryable: false };
  if (out.status === 'INCOMPLETE') return { ok: false, message: `The export stopped at page ${out.failedPage + 1} (${out.code}). Nothing was downloaded; you can try again.`, retryable: out.retryable };
  const omitted = omissionsOf(out.coverageManifest); const notice = omissionNotice(omitted);
  if (notice !== '') i.onProgress?.(notice.trim());   // said BEFORE the download starts
  return { ok: true, bytes: out.zip, filename: `firsttry-evidence-${i.runRef.slice(0, 16)}.zip`, sha256: await i.hasher.sha256Hex(out.zip), fileCount: out.fileCount, omitted };
}
