/**
 * LMR-02: UI-local runtime proof markers. Replaces the former server log relay (ft_uiLogRelay_v1, removed).
 * Markers are kept ONLY in the browser: a bounded in-memory ring, mirrored into a hidden DOM node (#ft-ui-markers) and the
 * console. Nothing is sent to the backend. Values are reduced to an allowlisted set of primitive fields (no free text, no
 * personal data, length-capped) so hosted acceptance can read the node from the rendered iframe without a server round trip.
 */
export const UI_PROOF_MARKERS: readonly string[] = Object.freeze([
  'UI_ENTRY_RUNTIME_PROOF', 'L0_DASHBOARD_RENDERED',
  '[FT_PROOF_UI_SNAPSHOT_SELECTED]', '[FT_PROOF_UI_ACTION_MODEL]', '[FT_PROOF_UI_SNAPSHOT_REVERTED]',
  '[FT_PROOF_UI_ACTION_MODEL_INITIAL]', '[FT_PROOF_UI_BUILD_IDENTITY]', '[FT_PROOF_UI_FOOTER_STATE]',
]);
export const UI_PROOF_MAX_ENTRIES = 50;
const MAX_STR = 80;
const MAX_FIELDS = 16;
const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;

export interface UiProofEntry { marker: string; seq: number; data: Record<string, string | number | boolean | null>; }

function sanitise(extra: unknown): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return out;
  let n = 0;
  for (const k of Object.keys(extra as object)) {
    if (n >= MAX_FIELDS) break;
    if (!SAFE_KEY.test(k)) continue;
    const v = (extra as Record<string, unknown>)[k];
    if (typeof v === 'string') out[k] = v.slice(0, MAX_STR);
    else if (typeof v === 'number') out[k] = Number.isFinite(v) ? v : null;
    else if (typeof v === 'boolean' || v === null) out[k] = v;
    else continue;
    n++;
  }
  return out;
}

const ring: UiProofEntry[] = [];
let seq = 0;

/** Records a marker locally. Unknown markers are dropped (returns false). Never throws, never performs I/O beyond DOM + console. */
export function recordUiProofMarker(marker: string, extra?: unknown, doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): boolean {
  if (!UI_PROOF_MARKERS.includes(marker)) return false;
  const entry: UiProofEntry = { marker, seq: ++seq, data: sanitise(extra) };
  ring.push(entry);
  while (ring.length > UI_PROOF_MAX_ENTRIES) ring.shift();
  try {
    if (doc && doc.body) {
      let el = doc.getElementById('ft-ui-markers');
      if (!el) {
        el = doc.createElement('pre');
        el.id = 'ft-ui-markers';
        el.setAttribute('data-ft-ui-markers', '1');
        el.setAttribute('data-ft-proof', 'ui-markers');   // proof node: excluded from customer-visible text like every other proof element
        el.className = 'ft-hidden';
        doc.body.appendChild(el);
      }
      el.textContent = JSON.stringify(ring);
    }
  } catch { /* diagnostics only: never break the UI */ }
  return true;
}

export function getUiProofMarkers(): readonly UiProofEntry[] { return ring.slice(); }
export function resetUiProofMarkersForTest(): void { ring.length = 0; seq = 0; }
