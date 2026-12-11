/**
 * Privacy section "free text in decisions and exceptions" (R76 PRIV4). Presentation only: the resolver (ft_privacyFreeText_v1) authorises (administrators), validates, runs the bounded certified redaction, and audits.
 * SCAN reads and reports counts per field class (never the text). REDACT needs the scope, the typed word REDACT, and is repeated while the server returns a cursor (sequential awaited calls, no timers).
 * The wording never says "clean": text without a pattern is not detected, and copies outside the app are not changed. Nothing is stored by the browser.
 */
import type { PrivacyInvoke } from './privacyErasure';

const MSG_DENIED = 'Only Jira administrators can redact stored text.';
const reasonOf = (r: any, fallback: string): string => String((r && (r.message || r.reason)) || fallback).slice(0, 400);

export function wirePrivacyFreeText(invoke: PrivacyInvoke, doc: Document = document): void {
  const el = <T extends HTMLElement>(id: string) => doc.getElementById(id) as T | null;
  const scanBtn = el<HTMLButtonElement>('ft-freetext-scan-btn'), scope = el<HTMLSelectElement>('ft-freetext-scope'), input = el<HTMLInputElement>('ft-freetext-confirm-input');
  const redactBtn = el<HTMLButtonElement>('ft-freetext-redact-btn'), statusEl = el<HTMLElement>('ft-freetext-status');
  if (!scanBtn || !scope || !input || !redactBtn || !statusEl) return;
  const say = (t: string) => { statusEl.textContent = t.slice(0, 900); };
  const fields = (o: any): string => Object.entries(o && typeof o === 'object' ? o : {}).map(([k, n]) => `${String(k)}: ${Number(n) || 0}`).join(', ') || 'none';

  scanBtn.addEventListener('click', async () => {
    if (scanBtn.disabled) return; scanBtn.disabled = true;
    try {
      let cursor: unknown = null; let flagged: Record<string, number> = {}; let scanned = 0; let complete = false;
      for (let i = 0; i < 40; i++) {
        say(`Scanning… ${scanned} record(s) so far.`);
        const r = await invoke('ft_privacyFreeText_v1', { action: 'SCAN', ...(cursor ? { cursor } : {}) });
        if (!r?.ok) { say(reasonOf(r, MSG_DENIED)); return; }
        scanned += Number(r.data?.scannedRecords) || 0;
        for (const [k, n] of Object.entries(r.data?.flaggedFields ?? {})) flagged[k] = (flagged[k] ?? 0) + (Number(n) || 0);
        cursor = r.data?.cursor ?? null; if (cursor === null) { complete = r.data?.status === 'COMPLETE_FOR_PATTERNS'; break; }
      }
      say(`${complete ? 'Scan finished' : 'Scan not finished (some records could not be read or more remain)'}: ${scanned} record(s), flagged fields: ${fields(flagged)}. A field that is not flagged is NOT proven free of personal data (a name has no pattern).`);
    } catch { say('The scan could not be completed. Try again.'); } finally { scanBtn.disabled = false; }
  });

  redactBtn.addEventListener('click', async () => {
    if (redactBtn.disabled) return; redactBtn.disabled = true;
    try {
      const typed = input.value.trim(); let cursor: unknown = null; const total: Record<string, number> = {}; let items = 0; let last: any = null;
      for (let i = 0; i < 40; i++) {
        say(`Redacting… ${items} item(s) visited.`);
        const r = await invoke('ft_privacyFreeText_v1', { action: 'REDACT', scope: scope.value, typedConfirmation: typed, ...(cursor ? { cursor } : {}) });
        if (!r?.ok) { say(reasonOf(r, MSG_DENIED)); return; }
        last = r.data; items += Number(r.data?.itemsVisited) || 0;
        for (const [k, n] of Object.entries(r.data?.fieldsRedacted ?? {})) total[k] = (total[k] ?? 0) + (Number(n) || 0);
        cursor = r.data?.cursor ?? null; if (cursor === null || r.data?.status === 'MIGRATION_PENDING') break;
      }
      input.value = '';
      if (last?.status === 'MIGRATION_PENDING') { say(`Not finished: ${Number(last.pending) || 0} item(s) are waiting (${(last.blocked ?? []).join(', ')}). Nothing is reported as complete. Run it again to resume.`); return; }
      say(`${cursor === null ? 'Finished for the records that were read' : 'Stopped before the end; run it again to continue'}. Redacted: ${fields(total)}. Text without a recognisable pattern was ${scope.value === 'ALL_TEXT' ? 'also redacted in the handled fields' : 'not touched'}; template names, Jira-derived names and copies outside the app are not changed.`);
    } catch { say('The connection was interrupted. Run it again: it resumes safely.'); } finally { redactBtn.disabled = false; }
  });
}
