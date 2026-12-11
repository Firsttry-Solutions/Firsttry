/**
 * HOTFIX r77 (storage keys): the smallest set of log-safety helpers the hotfix needs. A deliberately minimal re-implementation of the three behaviours of the
 * separate logging remediation branch (dev/r77-logging-monitoring-remediation) that are security-critical for this release; that branch's 90-file change is NOT imported.
 *  - tenantRef: a fixed-length keyed pseudonym of a tenant key. Logs never carry the tenant key, a prefix of it, or an unkeyed hash of it. Set the Forge variable
 *    FT_LOG_PSEUDONYM_KEY (16+ characters) to make refs correlate across invocations; without it a per-instance random key is used (refs correlate within one warm instance).
 *  - errorClass: an error reduced to its class name (never the message, stack or cause, which can carry storage key names).
 *  - validateUiRelay: the strict schema of the UI log relay (closed marker list, hex sha, request-id pattern); free text such as `extra` is never accepted or logged.
 */
import { createHmac, randomBytes } from 'node:crypto';

let instanceKey: Buffer | null = null;
const pseudonymKey = (): Buffer => {
  const env = typeof process !== 'undefined' ? process.env?.FT_LOG_PSEUDONYM_KEY : undefined;
  if (typeof env === 'string' && env.length >= 16) return Buffer.from(env, 'utf8');
  return (instanceKey ??= randomBytes(32));
};
/** 12 hex characters of HMAC-SHA256(key, tenantKey); "none" for an empty or non-string input. */
export function tenantRef(tenantKey: unknown): string {
  if (typeof tenantKey !== 'string' || tenantKey.length === 0) return 'none';
  return createHmac('sha256', pseudonymKey()).update('ft-log-tenant-v1\0').update(tenantKey).digest('hex').slice(0, 12);
}
/** Error class name only, restricted to a safe pattern. */
export function errorClass(e: unknown): string {
  const n = e && typeof e === 'object' ? (e as { constructor?: { name?: unknown } }).constructor?.name : typeof e;
  return typeof n === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(n) ? n : 'Error';
}

/** The markers the shipped UI relays (src/gadget-ui/src/main.ts relayMarkerToBackend). Anything else is rejected and never logged. */
export const UI_RELAY_MARKERS: readonly string[] = Object.freeze([
  'UI_ENTRY_RUNTIME_PROOF', 'L0_DASHBOARD_RENDERED', '[FT_PROOF_UI_SNAPSHOT_SELECTED]', '[FT_PROOF_UI_ACTION_MODEL]', '[FT_PROOF_UI_SNAPSHOT_REVERTED]',
  '[FT_PROOF_UI_ACTION_MODEL_INITIAL]', '[FT_PROOF_UI_BUILD_IDENTITY]', '[FT_PROOF_UI_FOOTER_STATE]',
]);
const SHA_RE = /^(?:[0-9a-f]{7,64}|UNSET)$/, REQ_RE = /^ui_\d{10,16}_[0-9a-f]{1,16}$/;
export type UiRelayCheck = { ok: true; marker: string; ui_git_sha: string; ui_req_id: string } | { ok: false; reasonCode: 'SCHEMA' | 'MARKER' | 'SHA' | 'REQ_ID' | 'TOO_LARGE' };
export function validateUiRelay(payload: unknown): UiRelayCheck {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, reasonCode: 'SCHEMA' };
  const keys = Object.keys(payload as object);
  if (keys.length > 4 || keys.some((k) => !['marker', 'ui_git_sha', 'ui_req_id', 'extra'].includes(k))) return { ok: false, reasonCode: 'SCHEMA' };
  let size = 0; try { size = JSON.stringify(payload).length; } catch { return { ok: false, reasonCode: 'SCHEMA' }; }
  if (size > 8192) return { ok: false, reasonCode: 'TOO_LARGE' };
  const p = payload as Record<string, unknown>;
  if (typeof p.marker !== 'string' || !UI_RELAY_MARKERS.includes(p.marker)) return { ok: false, reasonCode: 'MARKER' };
  if (typeof p.ui_git_sha !== 'string' || !SHA_RE.test(p.ui_git_sha)) return { ok: false, reasonCode: 'SHA' };
  if (typeof p.ui_req_id !== 'string' || p.ui_req_id.length > 40 || !REQ_RE.test(p.ui_req_id)) return { ok: false, reasonCode: 'REQ_ID' };
  return { ok: true, marker: p.marker.replace(/^\[|\]$/g, ''), ui_git_sha: p.ui_git_sha, ui_req_id: p.ui_req_id };
}
