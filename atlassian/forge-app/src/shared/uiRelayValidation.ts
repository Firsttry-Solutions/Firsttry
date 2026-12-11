/**
 * LMR-01: strict schema for the UI -> backend log relay (ft_uiLogRelay_v1). Pure.
 * - marker: closed enumeration (the markers the shipped UI emits); anything else is rejected, never logged.
 * - ui_git_sha: lowercase hex 7..64 chars, or the literal UNSET. ui_req_id: ui_<epoch-ms digits>_<hex>, at most 40 chars.
 * - no other top-level key may carry data: `extra` is accepted for compatibility with deployed UI bundles and DISCARDED (never logged, never stored).
 * - an unknown key, a non-object payload or an oversized payload is rejected.
 */
export const UI_RELAY_MARKERS: readonly string[] = Object.freeze([
  'UI_ENTRY_RUNTIME_PROOF', 'L0_DASHBOARD_RENDERED',
  '[FT_PROOF_UI_SNAPSHOT_SELECTED]', '[FT_PROOF_UI_ACTION_MODEL]', '[FT_PROOF_UI_SNAPSHOT_REVERTED]',
  '[FT_PROOF_UI_ACTION_MODEL_INITIAL]', '[FT_PROOF_UI_BUILD_IDENTITY]', '[FT_PROOF_UI_FOOTER_STATE]',
]);
const SHA = /^(?:[0-9a-f]{7,64}|UNSET)$/;
const REQ = /^ui_\d{10,16}_[0-9a-f]{1,16}$/;
const ALLOWED_KEYS = new Set(['marker', 'ui_git_sha', 'ui_req_id', 'extra']);
export const UI_RELAY_MAX_KEYS = 4;
export const UI_RELAY_MAX_BYTES = 8192;

export type UiRelayValidation =
  | { ok: true; marker: string; ui_git_sha: string; ui_req_id: string }
  | { ok: false; reasonCode: 'SCHEMA' | 'MARKER' | 'SHA' | 'REQ_ID' | 'TOO_LARGE' };

export function validateUiRelayPayload(payload: unknown): UiRelayValidation {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, reasonCode: 'SCHEMA' };
  const keys = Object.keys(payload as object);
  if (keys.length > UI_RELAY_MAX_KEYS) return { ok: false, reasonCode: 'SCHEMA' };
  for (const k of keys) if (!ALLOWED_KEYS.has(k)) return { ok: false, reasonCode: 'SCHEMA' };
  let size: number;
  try { size = JSON.stringify(payload).length; } catch { return { ok: false, reasonCode: 'SCHEMA' }; }
  if (size > UI_RELAY_MAX_BYTES) return { ok: false, reasonCode: 'TOO_LARGE' };
  const p = payload as Record<string, unknown>;
  if (typeof p.marker !== 'string' || !UI_RELAY_MARKERS.includes(p.marker)) return { ok: false, reasonCode: 'MARKER' };
  if (typeof p.ui_git_sha !== 'string' || p.ui_git_sha.length > 64 || !SHA.test(p.ui_git_sha)) return { ok: false, reasonCode: 'SHA' };
  if (typeof p.ui_req_id !== 'string' || p.ui_req_id.length > 40 || !REQ.test(p.ui_req_id)) return { ok: false, reasonCode: 'REQ_ID' };
  return { ok: true, marker: p.marker.replace(/^\[|\]$/g, ''), ui_git_sha: p.ui_git_sha, ui_req_id: p.ui_req_id };
}
