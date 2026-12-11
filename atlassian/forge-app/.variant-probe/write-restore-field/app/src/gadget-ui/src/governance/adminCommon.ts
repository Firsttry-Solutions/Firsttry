/**
 * Shared helpers of the governance administration panels (R76 final closure, GOVB). RENDER + WIRING ONLY: authority, validation limits, separation of duties, licence and identity decisions are made by the
 * server on every call; these helpers only (a) show the server's sentence, (b) keep one idempotency key per unchanged submission so a retry replays instead of writing twice, (c) make the states visible
 * (LOADING, READY, EMPTY, ERROR with retry, UNAUTHORISED_OR_REFUSED) and (d) require an explicit review-then-confirm step before any privileged write. Text is always set as text; no timers.
 */
import { setAttrOrClass } from '../brand/ui';
export type GovInvoke = (key: string, payload: Record<string, unknown>) => Promise<any>;
export type PanelState = 'LOADING' | 'READY' | 'EMPTY' | 'ERROR' | 'UNAUTHORISED_OR_REFUSED';

export const BTN = 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:4px 6px 4px 0;';
export const SECTION = 'margin:12px 0;border:1px solid var(--ft-border-strong);border-radius:6px;padding:12px 14px;';
export const TABLE = 'border-collapse:collapse;font-size:12px;width:100%;';
export const CELL = 'text-align:left;padding:4px 6px;border-bottom:1px solid var(--ft-border-strong);vertical-align:top;';

export const el = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = doc.createElement(tag); for (const [k, v] of Object.entries(attrs)) setAttrOrClass(e, k, v); if (text !== undefined) e.textContent = text; return e;
};
export const str = (v: unknown, n = 400): string => (typeof v === 'string' ? v.slice(0, n) : '');
export const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const LEAD: Readonly<Record<string, string>> = { LOADING: 'Loading: ', UNAUTHORISED_OR_REFUSED: 'Not available to you: ', ERROR: 'Error: ' };

/** The server's own sentence for a refusal (never a generic invention). */
export const refusalText = (r: any, fallback: string): string => String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.message && r.message !== r.code ? r.message : r.reason || (Array.isArray(r.reasons) && r.reasons[0]) || r.code))) || fallback).slice(0, 400);
/** A failure that may succeed on retry (network/platform error, conflict, ledger unavailable) as opposed to a refusal of the person's authority. */
export const isTransient = (r: any): boolean => !r || r.status === 'ERROR' || r.retryable === true || r.code === 'LEDGER_UNAVAILABLE';

/** Replaces the host content with one visible state line (role/aria-live by state) and an optional retry button for ERROR. */
export function stateNote(doc: Document, host: HTMLElement, text: string, state: Exclude<PanelState, 'READY' | 'EMPTY'>, retry?: () => void): void {
  const p = el(doc, 'p', { role: state === 'LOADING' ? 'status' : 'alert', 'aria-live': state === 'LOADING' ? 'polite' : 'assertive', 'data-ft-state': state, style: 'font-size:12px;margin:8px 0;' }, `${LEAD[state]}${text}`);
  host.replaceChildren(p);
  if (retry && state === 'ERROR') { const b = el(doc, 'button', { type: 'button', style: BTN }, 'Try again'); b.addEventListener('click', () => { stateNote(doc, host, 'Loading...', 'LOADING'); retry(); }); host.appendChild(b); }
}
/** Shows a read refusal: transient failures offer a retry, authority refusals do not. */
export function refuseNote(doc: Document, host: HTMLElement, r: any, fallback: string, retry: () => void): void {
  if (isTransient(r)) stateNote(doc, host, refusalText(r, fallback), 'ERROR', retry); else stateNote(doc, host, refusalText(r, fallback), 'UNAUTHORISED_OR_REFUSED');
}

const ALPHABET = '0123456789ghjkmnpqrstvwxyz';
/**
 * Request ids are random opaque tokens in groups of 8 separated by '-': a 24-character hex run would look like an Atlassian account id and the server refuses such an id as a possible direct identifier.
 * Uniqueness only; not a secret.
 */
const rand = (): string => {
  const c: any = (globalThis as any).crypto; const bytes = new Uint8Array(24);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes); else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  let out = ''; for (let i = 0; i < bytes.length; i++) { out += ALPHABET[bytes[i] % ALPHABET.length]; if (i % 8 === 7 && i < bytes.length - 1) out += '-'; }
  return out;
};
/** An id that satisfies the server's request-id patterns ([A-Za-z0-9._:-], 8..128; idempotency keys at most 120, never account-id-shaped). */
export const newRequestId = (prefix: string): string => `${prefix}-${rand()}`.slice(0, 100);

/**
 * One idempotency key per unchanged submission: the key is reused while the submitted content is identical (a retry after a failure or a double click is a REPLAY on the server), and a changed
 * content gets a new key (the server refuses the same key for different content). `release()` after a definitive outcome (applied or replayed) so the next submission is a new operation.
 */
export class SubmissionKey {
  private fp: string | null = null; private k: string | null = null;
  constructor(private readonly prefix: string) {}
  for(fingerprint: string): string { if (this.fp !== fingerprint || this.k === null) { this.fp = fingerprint; this.k = newRequestId(this.prefix); } return this.k; }
  release(): void { this.fp = null; this.k = null; }
}

/** The review-then-confirm step shared by every privileged write: the summary and consequences are shown, nothing is sent until the explicit confirm click, and a second click while sending is ignored. */
export interface ConfirmSpec { summary: string[]; consequences: string[]; confirmLabel: string; onConfirm: () => Promise<void>; onCancel: () => void }
export function renderConfirm(doc: Document, spec: ConfirmSpec): HTMLElement {
  const box = el(doc, 'div', { role: 'group', 'aria-label': 'Review before you confirm', 'data-ft-confirm': '1', style: 'border:2px solid var(--ft-border-strong);border-radius:6px;padding:8px 12px;margin:8px 0;' });
  box.appendChild(el(doc, 'p', { style: 'font-size:13px;font-weight:600;margin:2px 0;' }, 'Review before you confirm'));
  const ul = el(doc, 'ul', { style: 'margin:2px 0 2px 18px;padding:0;font-size:13px;' }); for (const s of spec.summary) ul.appendChild(el(doc, 'li', {}, s)); box.appendChild(ul);
  for (const c of spec.consequences) box.appendChild(el(doc, 'p', { style: 'font-size:12px;margin:2px 0;' }, c));
  const ok = el(doc, 'button', { type: 'button', 'data-ft-confirm-btn': '1', style: BTN }, spec.confirmLabel);
  const cancel = el(doc, 'button', { type: 'button', 'data-ft-cancel-btn': '1', style: BTN }, 'Cancel, change nothing');
  let busy = false;
  ok.addEventListener('click', () => { if (busy) return; busy = true; ok.disabled = true; cancel.disabled = true; ok.textContent = 'Sending...'; void spec.onConfirm().catch(() => undefined).finally(() => { busy = false; ok.disabled = false; cancel.disabled = false; ok.textContent = spec.confirmLabel; }); });
  cancel.addEventListener('click', () => { if (!busy) spec.onCancel(); });
  box.append(ok, cancel);
  return box;
}
export const field = (doc: Document, form: HTMLElement, id: string, label: string, input: HTMLElement, hint?: string): void => {
  const w = el(doc, 'div', { style: 'margin:6px 0;' }); w.appendChild(el(doc, 'label', { for: id, style: 'display:block;font-size:13px;font-weight:600;margin:0 0 2px 0;' }, label)); input.id = id;
  if (hint) { const hid = `${id}-hint`; w.appendChild(el(doc, 'span', { id: hid, style: 'display:block;font-size:12px;margin:0 0 2px 0;' }, hint)); input.setAttribute('aria-describedby', hid); }
  w.appendChild(input); form.appendChild(w);
};
