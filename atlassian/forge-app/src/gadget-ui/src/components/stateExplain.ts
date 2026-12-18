/**
 * Plain-language state vocabulary (R77 CX). RENDER ONLY: this file never decides a state; it only says, in one sentence each, what an already-decided evidence state
 * means and what it does NOT mean. Every sentence is a limit, not a promise: no sentence says or implies tamper evidence, compliance, certification, completeness or
 * complete deletion. A state this table does not know renders as UNKNOWN, never as a better state.
 */
export interface StateWords { readonly text: string; readonly symbol: string; readonly meaning: string }

import { EVIDENCE_STATES as V } from '../brand/evidenceStates';
/** Each existing evidence state key is kept (callers and servers use them); its WORDS come from the single brand vocabulary (src/brand/evidenceStates.ts). ATTENTION and UNKNOWN both read "Unverified" and keep distinct symbols and meanings. */
export const STATE_WORDS: Readonly<Record<string, StateWords>> = {
  OBSERVED: { text: V.AVAILABLE.label, symbol: V.AVAILABLE.glyph, meaning: V.AVAILABLE.meaning },
  ATTENTION: { text: V.UNVERIFIED.label, symbol: '!', meaning: 'Worth a look by a person. It is an indication from what was read, not a confirmed finding.' },
  UNKNOWN: { text: V.UNVERIFIED.label, symbol: V.UNVERIFIED.glyph, meaning: V.UNVERIFIED.meaning },
  NOT_AVAILABLE: { text: V.NOT_COLLECTED.label, symbol: V.NOT_COLLECTED.glyph, meaning: V.NOT_COLLECTED.meaning },
  PARTIAL: { text: V.PARTIAL.label, symbol: V.PARTIAL.glyph, meaning: V.PARTIAL.meaning },
  NOT_PERMITTED: { text: V.NOT_PERMITTED.label, symbol: V.NOT_PERMITTED.glyph, meaning: V.NOT_PERMITTED.meaning },
  NOT_COMPARABLE: { text: V.NOT_COMPARABLE.label, symbol: V.NOT_COMPARABLE.glyph, meaning: V.NOT_COMPARABLE.meaning },
  CONDITIONAL_LICENCE: { text: V.CONDITIONAL_LICENCE.label, symbol: V.CONDITIONAL_LICENCE.glyph, meaning: V.CONDITIONAL_LICENCE.meaning },
  CONDITIONAL_PERMISSIONS: { text: V.CONDITIONAL_PERMISSIONS.label, symbol: V.CONDITIONAL_PERMISSIONS.glyph, meaning: V.CONDITIONAL_PERMISSIONS.meaning },
  UNAVAILABLE: { text: V.UNAVAILABLE.label, symbol: V.UNAVAILABLE.glyph, meaning: V.UNAVAILABLE.meaning },
  VERIFIED: { text: V.VERIFIED.label, symbol: V.VERIFIED.glyph, meaning: V.VERIFIED.meaning },
};

/** Words for a state; any unrecognised or non-string state is shown as UNKNOWN (fail closed). */
export function stateWords(state: unknown): StateWords & { readonly key: string } {
  const k = typeof state === 'string' && Object.prototype.hasOwnProperty.call(STATE_WORDS, state) ? state : 'UNKNOWN';
  return { key: k, ...STATE_WORDS[k] };
}

/** What a content digest in an export does and does not tell you. `pinned` is true only when a reference digest was recorded outside the export. */
export function integrityMeaning(pinned: boolean): string {
  return pinned
    ? 'A reference digest was recorded for this item, so a changed byte can be detected by comparing it with that reference. It does not show who changed it.'
    : 'This digest was computed by the app and is not anchored to a separate reference. It helps detect accidental change only; it is not tamper-evident.';
}

/** Deletion wording: names what was removed and what is not covered, never "complete". */
export const DELETION_LIMIT = 'Deletion removes the records this app holds. It does not cover copies you already downloaded or anything the Atlassian platform keeps under its own terms.';

type Make = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Record<string, string>, text?: string) => HTMLElementTagNameMap[K];
const el: Make = (tag, attrs = {}, text) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text !== undefined) e.textContent = text; return e; };

/** A "What these states mean" list for exactly the states present (no list when none). Native details/summary: keyboard operable, closed by default. */
export function renderStateLegend(states: Iterable<unknown>): HTMLElement | null {
  const keys = [...new Set([...states].map((s) => stateWords(s).key))];
  if (keys.length === 0) return null;
  const d = el('details', { 'data-ft-legend': '1', class: 'ft-notice' });
  d.appendChild(el('summary', {}, 'What these states mean'));
  const dl = el('dl', { style: 'margin:4px 0 0 0;' });
  for (const k of keys) { const w = STATE_WORDS[k]; dl.appendChild(el('dt', { style: 'font-weight:600;' }, `${w.symbol} ${w.text}`)); dl.appendChild(el('dd', { style: 'margin:0 0 4px 16px;' }, w.meaning)); }
  d.appendChild(dl);
  return d;
}

/** Explicit panel for "this could not be shown": names the state (UNKNOWN or NOT_PERMITTED), the reason and a next step. role=status so it is announced politely. */
export function renderUnavailable(title: string, state: 'UNKNOWN' | 'NOT_PERMITTED', reason: string, nextStep: string): HTMLElement {
  const w = stateWords(state); const id = `ft-un-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'panel'}`;
  const root = el('section', { 'aria-labelledby': id, 'data-ft-unavailable': w.key, tabindex: '-1', class: 'ft-panel-unavailable' });
  root.appendChild(el('h3', { id, style: 'margin:0 0 6px 0;font-size:15px;' }, title));
  const live = el('div', { role: 'status', 'aria-live': 'polite' });
  live.appendChild(el('p', { style: 'margin:0 0 4px 0;font-weight:600;' }, `${w.symbol} ${w.text}: ${reason}`));
  live.appendChild(el('p', { style: 'margin:0 0 4px 0;font-size:12px;' }, w.meaning));
  live.appendChild(el('p', { style: 'margin:0;font-size:12px;' }, `Next step: ${nextStep}`));
  root.appendChild(live);
  return root;
}
