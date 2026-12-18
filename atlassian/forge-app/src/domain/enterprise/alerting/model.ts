/**
 * LMR-03 alert model (pure, platform-free). Alerts are COUNTS AND OPAQUE IDS ONLY: no personal data, no free text, no Jira content, no site identity.
 *
 *  - An AlertEvent is a closed shape: kind (enumerated), severity (shared vocabulary), count (bounded integer), refs (opaque record ids, shape-checked), sourceId (dedupe key). Any other key is refused.
 *  - The external payload is BUILT here from the event (fixed templates); nothing the caller supplies is copied into it except the validated fields above. Hard size cap.
 *  - A destination URL is validated against a per-kind HTTPS host allowlist (no IP literals, no userinfo, no port, no query, exact path shape, no normalisation difference). Generic webhooks have an EMPTY
 *    allowlist: a host must be added here by the owner (together with the manifest variant) before any generic destination can be stored. Redirects are never followed (adapter contract).
 */
import { createHash } from 'node:crypto';
import { isSeverity, type Severity } from '../severity';

export const ALERT_KINDS = ['ESCALATION_RAISED', 'BRIEFING_READY', 'DRIFT_DETECTED', 'COLLECTION_DEGRADED', 'REVIEW_REMINDER', 'REVIEW_REMINDER_LIMIT'] as const;
export type AlertKind = typeof ALERT_KINDS[number];
export const KIND_LABEL: Readonly<Record<AlertKind, string>> = Object.freeze({
  ESCALATION_RAISED: 'Escalated findings need attention', BRIEFING_READY: 'A new management briefing is ready', DRIFT_DETECTED: 'Configuration drift detected', COLLECTION_DEGRADED: 'Evidence collection is degraded', REVIEW_REMINDER: 'Independent reviews are waiting for a reviewer', REVIEW_REMINDER_LIMIT: 'Reminders could not be calculated: coverage is incomplete or the processing limit was reached',
});
export const DESTINATION_KINDS = ['SLACK', 'TEAMS', 'GENERIC'] as const;
export type DestinationKind = typeof DESTINATION_KINDS[number];

export const ALERT_LIMITS = Object.freeze({ maxCount: 1_000_000, maxRefs: 10, maxPayloadBytes: 2048, maxUrlLength: 512, inboxListMax: 50, inboxScanMax: 1000, inboxCap: 500, maxAttempts: 5, maxPerHour: 30, batch: 25, outboxMaxAgeMs: 24 * 3_600_000, outboxTtlDays: 7, deadTtlDays: 30, retryDelaysMs: [3_600_000, 7_200_000, 14_400_000, 28_800_000] as readonly number[] });

export interface AlertEvent { readonly kind: AlertKind; readonly severity: Severity; readonly count: number; readonly refs: readonly string[]; readonly sourceId: string; readonly occurredAtUtc: string }
const EVENT_KEYS = ['kind', 'severity', 'count', 'refs', 'sourceId', 'occurredAtUtc'];
const REF = /^[A-Za-z0-9][A-Za-z0-9._-]{3,63}$/;
const ACCOUNT_ID_24HEX = /^[0-9a-f]{24}$/;   // an Atlassian account id: never an acceptable reference
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
export type EventRefusal = 'NOT_OBJECT' | 'UNKNOWN_KEY' | 'KIND' | 'SEVERITY' | 'COUNT' | 'REFS' | 'REF_SHAPE' | 'SOURCE_ID' | 'OCCURRED_AT';
export function validateAlertEvent(x: unknown): { ok: true; event: AlertEvent } | { ok: false; code: EventRefusal } {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return { ok: false, code: 'NOT_OBJECT' };
  const o = x as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!EVENT_KEYS.includes(k)) return { ok: false, code: 'UNKNOWN_KEY' };
  if (typeof o.kind !== 'string' || !(ALERT_KINDS as readonly string[]).includes(o.kind)) return { ok: false, code: 'KIND' };
  if (!isSeverity(o.severity)) return { ok: false, code: 'SEVERITY' };
  if (!Number.isInteger(o.count) || (o.count as number) < 0 || (o.count as number) > ALERT_LIMITS.maxCount) return { ok: false, code: 'COUNT' };
  if (!Array.isArray(o.refs) || o.refs.length > ALERT_LIMITS.maxRefs) return { ok: false, code: 'REFS' };
  for (const r of o.refs) if (typeof r !== 'string' || !REF.test(r) || ACCOUNT_ID_24HEX.test(r)) return { ok: false, code: 'REF_SHAPE' };
  if (typeof o.sourceId !== 'string' || !REF.test(o.sourceId)) return { ok: false, code: 'SOURCE_ID' };
  if (typeof o.occurredAtUtc !== 'string' || !UTC.test(o.occurredAtUtc) || Number.isNaN(Date.parse(o.occurredAtUtc))) return { ok: false, code: 'OCCURRED_AT' };
  return { ok: true, event: Object.freeze({ kind: o.kind as AlertKind, severity: o.severity as Severity, count: o.count as number, refs: Object.freeze([...(o.refs as string[])]), sourceId: o.sourceId, occurredAtUtc: o.occurredAtUtc }) };
}
/** Deterministic id: one alert per (kind, source). A replay of the same source gives the same id and is a no-op (create-only stores). */
export const alertIdOf = (kind: AlertKind, sourceId: string): string => createHash('sha256').update(`ft-alert:v1|${kind}|${sourceId}`, 'utf8').digest('hex').slice(0, 24);

// ---- payload (minimised) -------------------------------------------------------------------------------------------------------------------------
export function buildPayload(kind: DestinationKind, alertId: string, e: AlertEvent): string {
  const text = `FirstTry alert: ${KIND_LABEL[e.kind]}. Severity ${e.severity}, count ${e.count}, id ${alertId}. Open FirstTry for details.`;
  const body = kind === 'GENERIC'
    ? { schema: 'firsttry-alert/1', alertId, kind: e.kind, severity: e.severity, count: e.count, refs: e.refs, occurredAtUtc: e.occurredAtUtc }
    : { text };
  const s = JSON.stringify(body);
  if (Buffer.byteLength(s, 'utf8') > ALERT_LIMITS.maxPayloadBytes) throw new Error('PAYLOAD_TOO_LARGE');
  return s;
}

// ---- destination validation (SSRF-resistant) -------------------------------------------------------------------------------------------------------
/** Hosts the owner has approved for GENERIC destinations. EMPTY by default: adding an entry is an owner decision that also needs the manifest egress declaration (docs/enterprise/ALERTING_LMR03_R77.md). */
export const GENERIC_HOST_ALLOWLIST: readonly string[] = Object.freeze([]);
const SLACK_HOST = 'hooks.slack.com';
const SLACK_PATH = /^\/services\/T[A-Z0-9]{8,12}\/B[A-Z0-9]{8,12}\/[A-Za-z0-9]{16,40}$/;
const TEAMS_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.webhook\.office\.com$/;
const TEAMS_PATH = /^\/webhookb2\/[A-Za-z0-9@._-]{8,200}\/IncomingWebhook\/[A-Za-z0-9]{16,64}\/[A-Za-z0-9-]{8,64}$/;
const GENERIC_PATH = /^\/[A-Za-z0-9._~/-]{0,400}$/;
/** The manifest egress addresses a variant must declare for the fixed destinations (pinned equal to the example manifest by a test). */
export const EGRESS_MANIFEST_ADDRESSES: readonly string[] = Object.freeze([SLACK_HOST, '*.webhook.office.com']);
export type UrlRefusal = 'NOT_STRING' | 'TOO_LONG' | 'BAD_CHARACTERS' | 'UNPARSEABLE' | 'NOT_HTTPS' | 'USERINFO' | 'PORT' | 'QUERY_OR_FRAGMENT' | 'NOT_NORMALISED' | 'IP_LITERAL' | 'HOST_NOT_ALLOWED' | 'PATH_NOT_ALLOWED' | 'KIND';
export function validateWebhookUrl(raw: unknown, kind: unknown): { ok: true; url: string; host: string } | { ok: false; code: UrlRefusal } {
  if (typeof raw !== 'string') return { ok: false, code: 'NOT_STRING' };
  if (typeof kind !== 'string' || !(DESTINATION_KINDS as readonly string[]).includes(kind)) return { ok: false, code: 'KIND' };
  if (raw.length > ALERT_LIMITS.maxUrlLength) return { ok: false, code: 'TOO_LONG' };
  if (/[^\x21-\x7e]/.test(raw) || /[\\%]/.test(raw)) return { ok: false, code: 'BAD_CHARACTERS' };   // whitespace, control and non-ASCII, backslash, percent-encoding (userinfo is refused after parsing)
  let u: URL; try { u = new URL(raw); } catch { return { ok: false, code: 'UNPARSEABLE' }; }
  if (u.protocol !== 'https:') return { ok: false, code: 'NOT_HTTPS' };
  if (u.username !== '' || u.password !== '') return { ok: false, code: 'USERINFO' };
  const h = u.hostname;
  if (h.startsWith('[') || /^[0-9.]+$/.test(h) || /^0x[0-9a-f]+$/i.test(h) || /(^|\.)(\d+|0x[0-9a-f]+)$/i.test(h) || !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(h) || h.includes('..') || h.includes('xn--')) return { ok: false, code: 'IP_LITERAL' };
  if (u.port !== '' || /^https:\/\/[^/]*:/.test(raw)) return { ok: false, code: 'PORT' };
  if (u.search !== '' || u.hash !== '' || raw.includes('?') || raw.includes('#')) return { ok: false, code: 'QUERY_OR_FRAGMENT' };
  if (u.href !== raw) return { ok: false, code: 'NOT_NORMALISED' };   // nothing may be changed by URL normalisation (case, dot segments, default port, trailing dot)
  const hostOk = kind === 'SLACK' ? h === SLACK_HOST : kind === 'TEAMS' ? TEAMS_HOST.test(h) : GENERIC_HOST_ALLOWLIST.includes(h);
  if (!hostOk) return { ok: false, code: 'HOST_NOT_ALLOWED' };
  const pathOk = kind === 'SLACK' ? SLACK_PATH.test(u.pathname) : kind === 'TEAMS' ? TEAMS_PATH.test(u.pathname) : GENERIC_PATH.test(u.pathname) && !u.pathname.includes('/../') && !u.pathname.includes('/./');
  if (!pathOk) return { ok: false, code: 'PATH_NOT_ALLOWED' };
  return { ok: true, url: raw, host: h };
}
/** A display mask: scheme and host only; the path (which carries the secret) is never shown. */
export const maskedDestination = (host: string): string => `https://${host}/…`;

// ---- records ---------------------------------------------------------------------------------------------------------------------------------------
export interface InboxRecord { readonly schemaVersion: 1; readonly alertId: string; readonly kind: AlertKind; readonly severity: Severity; readonly count: number; readonly refs: readonly string[]; readonly occurredAtUtc: string; readonly raisedAtUtc: string; readonly acknowledgedAtUtc: string | null; readonly groupId?: string; readonly suppressed?: boolean; readonly changed?: boolean }
export interface OutboxRecord { readonly schemaVersion: 1; readonly alertId: string; readonly event: AlertEvent; readonly queuedAtUtc: string; readonly attempts: number; readonly nextAttemptAtUtc: string; readonly lastCode: string | null }
export interface DeadLetterRecord { readonly schemaVersion: 1; readonly alertId: string; readonly kind: AlertKind; readonly severity: Severity; readonly count: number; readonly queuedAtUtc: string; readonly deadAtUtc: string; readonly attempts: number; readonly reasonCode: string }
export const MIN_SEVERITIES: readonly Severity[] = Object.freeze(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);
export interface AlertConfigRecord { readonly schemaVersion: 1; readonly seq: number; readonly enabled: boolean; readonly destinationKind: DestinationKind; readonly host: string; readonly minSeverity: Severity; readonly updatedAtUtc: string }
export interface AlertStats { readonly sent: number; readonly deadLettered: number; readonly lastSuccessAtUtc: string | null; readonly lastFailureCode: string | null; readonly lastFailureAtUtc: string | null }
