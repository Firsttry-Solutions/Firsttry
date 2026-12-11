/**
 * The ONE vocabulary for evidence status (R77 brand consistency). Exactly ten words. Every state has a text label AND a distinct glyph (a status is never carried by colour alone). RENDER ONLY:
 * nothing here decides a state; it names an already-decided state and says what it does not mean. A raw state this table cannot map renders as Unverified (fail closed), never as a better state.
 */
export type EvidenceStateId = 'AVAILABLE' | 'NOT_COLLECTED' | 'PARTIAL' | 'NOT_PERMITTED' | 'NOT_COMPARABLE' | 'UNVERIFIED' | 'CONDITIONAL_LICENCE' | 'CONDITIONAL_PERMISSIONS' | 'UNAVAILABLE' | 'VERIFIED';
export interface EvidenceStateDef { readonly id: EvidenceStateId; readonly label: string; readonly glyph: string; readonly tone: 'ok' | 'neutral' | 'warn' | 'danger' | 'info'; readonly meaning: string }

export const EVIDENCE_STATES: Readonly<Record<EvidenceStateId, EvidenceStateDef>> = {
  AVAILABLE: { id: 'AVAILABLE', label: 'Available', glyph: '✓', tone: 'ok', meaning: 'The app read this from Jira at the time shown. It does not mean the whole site was read.' },
  NOT_COLLECTED: { id: 'NOT_COLLECTED', label: 'Not collected', glyph: '–', tone: 'neutral', meaning: 'Nothing was read for this item, so nothing can be said about it.' },
  PARTIAL: { id: 'PARTIAL', label: 'Partial', glyph: '◐', tone: 'warn', meaning: 'Only part of the source was read. Items that were not read can hide a match.' },
  NOT_PERMITTED: { id: 'NOT_PERMITTED', label: 'Not permitted', glyph: '⊘', tone: 'danger', meaning: 'The permissions available to the app or to you did not allow reading this. Ask a Jira administrator.' },
  NOT_COMPARABLE: { id: 'NOT_COMPARABLE', label: 'Not comparable', glyph: '≠', tone: 'neutral', meaning: 'The two sides were not read the same way, so a difference between them cannot be stated.' },
  UNVERIFIED: { id: 'UNVERIFIED', label: 'Unverified', glyph: '?', tone: 'warn', meaning: 'The app could not establish this. Unverified is not a pass and not a fail.' },
  CONDITIONAL_LICENCE: { id: 'CONDITIONAL_LICENCE', label: 'Conditional on licence', glyph: '◇', tone: 'info', meaning: 'This needs an active FirstTry subscription. What is already stored stays readable and exportable.' },
  CONDITIONAL_PERMISSIONS: { id: 'CONDITIONAL_PERMISSIONS', label: 'Conditional on permissions', glyph: '◈', tone: 'info', meaning: 'This depends on permissions that the app or the person using it may not hold.' },
  UNAVAILABLE: { id: 'UNAVAILABLE', label: 'Unavailable', glyph: '✕', tone: 'danger', meaning: 'This could not be shown right now. Nothing was changed.' },
  VERIFIED: { id: 'VERIFIED', label: 'Verified', glyph: '◉', tone: 'ok', meaning: 'A check against a recorded reference passed. It says what was checked and nothing beyond that.' },
};
/** The exact vocabulary, in display order. */
export const VOCABULARY: readonly string[] = Object.values(EVIDENCE_STATES).map((s) => s.label);

/** Existing typed states of this code base mapped to the vocabulary. Unknown input maps to UNVERIFIED. */
const MAP: Readonly<Record<string, EvidenceStateId>> = {
  // evidence row states (components/stateExplain)
  OBSERVED: 'AVAILABLE', ATTENTION: 'UNVERIFIED', UNKNOWN: 'UNVERIFIED', NOT_AVAILABLE: 'NOT_COLLECTED', PARTIAL: 'PARTIAL', NOT_PERMITTED: 'NOT_PERMITTED',
  // governance view states (governance/common ViewState, adminCommon PanelState)
  EMPTY: 'NOT_COLLECTED', ERROR: 'UNAVAILABLE', STALE: 'UNVERIFIED', UNAUTHORISED: 'NOT_PERMITTED', UNAUTHORISED_OR_REFUSED: 'NOT_PERMITTED', UNAVAILABLE: 'UNAVAILABLE', READY: 'AVAILABLE',
  // licence / runtime
  LICENSE_REQUIRED: 'CONDITIONAL_LICENCE', LICENCE_REQUIRED: 'CONDITIONAL_LICENCE', LICENSED: 'AVAILABLE', VERIFIED: 'VERIFIED',
  NOT_COMPARABLE: 'NOT_COMPARABLE', CONDITIONAL_PERMISSIONS: 'CONDITIONAL_PERMISSIONS', CONDITIONAL_LICENCE: 'CONDITIONAL_LICENCE', AVAILABLE: 'AVAILABLE', NOT_COLLECTED: 'NOT_COLLECTED', UNVERIFIED: 'UNVERIFIED',
};
export function evidenceState(raw: unknown): EvidenceStateDef {
  const id = typeof raw === 'string' && Object.prototype.hasOwnProperty.call(MAP, raw) ? MAP[raw] : 'UNVERIFIED';
  return EVIDENCE_STATES[id];
}
/** True when the raw state is known to the mapping (so a caller can tell a real Unverified from a fail-closed one). */
export const isMappedState = (raw: unknown): boolean => typeof raw === 'string' && Object.prototype.hasOwnProperty.call(MAP, raw);

/**
 * A status indicator: glyph + label text, tone class for colour as a SECONDARY cue only. The glyph is aria-hidden because the label carries the meaning for assistive technology.
 */
export function stateBadge(raw: unknown, doc: Document = document): HTMLElement {
  const s = evidenceState(raw);
  const b = doc.createElement('span'); b.className = `ft-state ft-state--${s.tone}`; b.setAttribute('data-ft-evidence-state', s.id);
  const g = doc.createElement('span'); g.className = 'ft-state__glyph'; g.setAttribute('aria-hidden', 'true'); g.textContent = s.glyph;
  const t = doc.createElement('span'); t.className = 'ft-state__label'; t.textContent = s.label;
  b.append(g, t); return b;
}
