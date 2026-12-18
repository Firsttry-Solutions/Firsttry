/**
 * Display model for the progress of a paged export (pure). The UI renders it; it decides nothing. Phases are reported by the assembler's caller from the
 * assembler's own outcome, so a phase never claims more than was verified: COMPLETE means every page and the whole-pack hash were verified, and even then
 * the person must still run the bundled verifier on the downloaded pack.
 */
export type ExportPhase = 'IDLE' | 'OPENING' | 'FETCHING' | 'VERIFYING' | 'COMPLETE' | 'INCOMPLETE' | 'REFUSED' | 'DENIED';
export interface ExportUiState { phase: ExportPhase; fetchedPages: number; totalPages: number; code: string | null; retryable: boolean }
export interface ExportViewModel {
  phase: ExportPhase; statusLabel: string; statusSymbol: string; detail: string; progress: { value: number; max: number; text: string } | null;
  canStart: boolean; canResume: boolean; canDownload: boolean; notice: string;
}
const SAFE = (c: unknown): string => (typeof c === 'string' && /^[A-Z0-9_]{3,64}$/.test(c) ? c : 'UNKNOWN');
const NOTICE = 'A downloaded pack proves integrity and internal consistency only when checked with the verifier inside it. It does not prove authorship, authenticity or any compliance status.';

export function exportViewModel(s: ExportUiState): ExportViewModel {
  const total = Number.isInteger(s?.totalPages) && s.totalPages > 0 ? s.totalPages : 0;
  const got = Number.isInteger(s?.fetchedPages) && s.fetchedPages >= 0 ? Math.min(s.fetchedPages, total) : 0;
  const prog = total > 0 ? { value: got, max: total, text: `${got} of ${total} pages received and checked` } : null;
  const base = { notice: NOTICE, progress: null as ExportViewModel['progress'], canStart: false, canResume: false, canDownload: false };
  switch (s?.phase) {
    case 'IDLE': return { ...base, phase: 'IDLE', statusLabel: 'Ready to export', statusSymbol: 'i', detail: 'Select Export to prepare the evidence pack.', canStart: true };
    case 'OPENING': return { ...base, phase: 'OPENING', statusLabel: 'Preparing the export', statusSymbol: '…', detail: 'Asking the app for the list of files and pages.' };
    case 'FETCHING': return { ...base, phase: 'FETCHING', statusLabel: 'Receiving pages', statusSymbol: '…', detail: 'Each page is checked against its recorded hash before it is kept.', progress: prog };
    case 'VERIFYING': return { ...base, phase: 'VERIFYING', statusLabel: 'Checking the whole pack', statusSymbol: '…', detail: 'Every file and the whole-pack hash are checked before the pack is built.', progress: prog };
    case 'COMPLETE': return { ...base, phase: 'COMPLETE', statusLabel: 'Pack assembled and checked', statusSymbol: '✓', detail: 'Every page and the whole-pack hash matched. Run the verifier from the pack to check its contents.', progress: prog, canDownload: true };
    case 'INCOMPLETE': return { ...base, phase: 'INCOMPLETE', statusLabel: 'Export stopped', statusSymbol: '!', detail: `The export stopped (${SAFE(s.code)}). No pack was produced.${s.retryable ? ' Pages already received and checked are kept.' : ''}`, progress: prog, canResume: s.retryable === true, canStart: s.retryable !== true };
    case 'REFUSED': return { ...base, phase: 'REFUSED', statusLabel: 'Export refused', statusSymbol: '!', detail: `The export plan failed its checks (${SAFE(s.code)}). No pack was produced.`, canStart: true };
    case 'DENIED': return { ...base, phase: 'DENIED', statusLabel: 'Not permitted', statusSymbol: '×', detail: 'You do not have permission to export evidence.' };
    default: return { ...base, phase: 'IDLE', statusLabel: 'Unknown state', statusSymbol: '?', detail: 'The export state is not known.' };
  }
}
