/**
 * safeLog - the one central, privacy-safe operational log helper (R77 logging/monitoring remediation, LMR-01).
 *
 * Rules enforced here (not by caller discipline):
 *  - the event name is a fixed UPPER_SNAKE token; anything else is replaced by LOG_EVENT_INVALID;
 *  - only ALLOWLISTED field names are emitted; every other field is dropped and only counted (`dropped`);
 *  - values are numbers, booleans, or short strings made of [A-Za-z0-9_.:-] only (no spaces, no '@', no URLs, no free text);
 *    a string that fails the pattern is replaced by the literal "INVALID" (its content is never logged);
 *  - tenant references are a FIXED-LENGTH (12 hex) HMAC-SHA256 pseudonym (tenantRef), never the tenant key, never a
 *    prefix of it, never an unkeyed hash of it, and never a hash derived from an administrator binding;
 *  - errors are reduced to a class name and a code (errorClass / errorCode); the message, stack and cause are never logged.
 *
 * Correlation key: set the Forge variable FT_LOG_PSEUDONYM_KEY (>= 16 chars) to make tenantRef stable across invocations.
 * Without it a per-runtime-instance random key is used: refs correlate within one warm instance only, and are never reversible.
 */
import { createHmac, randomBytes } from 'crypto';

export type SafeLogLevel = 'info' | 'warn' | 'error';

/** Closed set of field names that may appear in an operational log line. */
export const SAFE_LOG_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'action', 'phase', 'status', 'ok', 'code', 'reasonCode', 'errorClass', 'errorCode', 'resolver', 'component', 'marker',
  'mode', 'trigger', 'count', 'deleted', 'remaining', 'failed', 'found', 'stillPresent', 'attempts', 'records', 'keys',
  'runs', 'durationMs', 'retryAfterSeconds', 'completeness', 'saved', 'tenantRef', 'ui_req_id', 'ui_git_sha',
  'backend_build_sha', 'snapshots', 'swapShape', 'expireMetaReturned', 'level', 'version', 'kind', 'source', 'stage', 'result',
]);

const SAFE_VALUE = /^[A-Za-z0-9_.:-]{0,64}$/;
const EVENT_NAME = /^[A-Z][A-Z0-9_]{2,63}$/;

let processKey: Buffer | null = null;
function pseudonymKey(): Buffer {
  const env = typeof process !== 'undefined' ? process.env?.FT_LOG_PSEUDONYM_KEY : undefined;
  if (typeof env === 'string' && env.length >= 16) return Buffer.from(env, 'utf8');
  if (!processKey) processKey = randomBytes(32);
  return processKey;
}

/** Fixed-length (12 hex) keyed pseudonym of a tenant key. Empty/non-string input yields "none". */
export function tenantRef(tenantKey: unknown): string {
  if (typeof tenantKey !== 'string' || tenantKey.length === 0) return 'none';
  return createHmac('sha256', pseudonymKey()).update('ft-log-tenant-v1\0').update(tenantKey).digest('hex').slice(0, 12);
}

/**
 * Fixed-length (12 hex) keyed pseudonym of a person or group reference, for audit lines that must say "the same subject" without naming it.
 * Keyed with the same secret as tenantRef and separated by kind, so it is neither reversible nor linkable to an unkeyed hash of the account number or group name.
 */
export function subjectRef(kind: 'person' | 'group' | 'subject', value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return 'none';
  const ref = createHmac('sha256', pseudonymKey()).update(`ft-log-${kind}-v1\0`).update(value).digest('hex').slice(0, 12);
  if (issuedRefs.size >= 20_000) issuedRefs.clear();
  issuedRefs.add(ref);
  return ref;
}
/** The keyed refs this process has issued: an audit line passes such a ref as it is (it is already a pseudonym) and keys every other value. */
const issuedRefs = new Set<string>();

/** A caller-supplied token reduced to a safe, length-capped identifier; anything else becomes "INVALID" (never echoed). */
export function safeToken(v: unknown, fallback = 'none'): string {
  if (v === undefined || v === null || v === '') return fallback;
  return typeof v === 'string' && SAFE_VALUE.test(v) ? v : 'INVALID';
}

/** Error reduced to class + code. Never the message, stack, cause or any property value other than a safe-pattern `code`. */
export function errorFields(e: unknown): { errorClass: string; errorCode: string } {
  let cls = 'NonError';
  let code = 'NONE';
  if (e && typeof e === 'object') {
    const n = (e as { constructor?: { name?: unknown } }).constructor?.name;
    cls = typeof n === 'string' && SAFE_VALUE.test(n) && n.length > 0 ? n : 'Object';
    const c = (e as { code?: unknown }).code;
    if ((typeof c === 'string' || typeof c === 'number') && SAFE_VALUE.test(String(c)) && String(c).length > 0) code = String(c);
  } else if (e !== undefined && e !== null) {
    cls = typeof e;
  }
  return { errorClass: cls, errorCode: code };
}

function sanitize(fields: Record<string, unknown>): { out: Record<string, string | number | boolean | null>; dropped: number } {
  const out: Record<string, string | number | boolean | null> = {};
  let dropped = 0;
  for (const k of Object.keys(fields)) {
    if (!SAFE_LOG_ALLOWED_KEYS.has(k)) { dropped++; continue; }
    const v = fields[k];
    if (v === undefined) continue;
    if (v === null) out[k] = null;
    else if (typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'number') out[k] = Number.isFinite(v) ? v : null;
    else if (typeof v === 'string') out[k] = SAFE_VALUE.test(v) ? v : 'INVALID';
    else { out[k] = 'INVALID'; }
  }
  return { out, dropped };
}

/** Builds the single-line JSON string that safeLog emits (exported for tests). */
export function formatSafeLog(level: SafeLogLevel, event: string, fields: Record<string, unknown> = {}): string {
  let res: { out: Record<string, string | number | boolean | null>; dropped: number };
  try { res = sanitize(fields && typeof fields === 'object' ? fields : {}); } catch { res = { out: {}, dropped: 1 }; }   // a hostile getter / proxy can never make logging throw or leak
  const { out, dropped } = res;
  return JSON.stringify({ event: EVENT_NAME.test(event) ? event : 'LOG_EVENT_INVALID', level, ...out, ...(dropped ? { dropped } : {}) });
}

export function safeLog(level: SafeLogLevel, event: string, fields: Record<string, unknown> = {}): void {
  const line = formatSafeLog(level, event, fields);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

/** Convenience: log a caught error as class + code only, with an optional safe context. */
export function safeLogError(event: string, e: unknown, fields: Record<string, unknown> = {}): void {
  safeLog('error', event, { ...fields, ...errorFields(e) });
}

/** The fields of an audit line (an AuditEvent has more; only these are ever written). A missing field stays missing, a null stays null, anything else is reduced by safeToken. */
/** The only subjectRef values that are written as they are: fixed words of the product, never a name. Every other value (a run, a campaign, a review item, an account, a group, a project) is reduced to a keyed 12-hex pseudonym: a charset check alone would let an account number or a project key through. */
const FIXED_SUBJECTS: ReadonlySet<string> = new Set(['schedule', 'collection-flags']);
export function auditSubjectRef(v: unknown): string {
  if (typeof v === 'string' && (FIXED_SUBJECTS.has(v) || issuedRefs.has(v))) return v;
  return subjectRef('subject', v);
}
export interface AuditLogFields { readonly eventId?: unknown; readonly kind?: unknown; readonly outcome?: unknown; readonly capability?: unknown; readonly reasonCode?: unknown; readonly subjectRef?: unknown }
/** THE one place that writes an enterprise audit line to the log: every value passes safeToken (a value outside [A-Za-z0-9_.:-]{0,64} becomes "INVALID" and is never echoed). `actor` is the already-reduced label of the actor. */
export function emitEnterpriseAuditLine(e: AuditLogFields, actor?: string): void {
  console.log(JSON.stringify({
    marker: '[FT_ENTERPRISE_AUDIT]',
    eventId: e.eventId === undefined ? undefined : e.eventId === null ? null : safeToken(e.eventId),
    kind: e.kind === undefined ? undefined : e.kind === null ? null : safeToken(e.kind),
    outcome: e.outcome === undefined ? undefined : e.outcome === null ? null : safeToken(e.outcome),
    capability: e.capability === undefined ? undefined : e.capability === null ? null : safeToken(e.capability),
    reasonCode: e.reasonCode === undefined ? undefined : e.reasonCode === null ? null : safeToken(e.reasonCode),
    subjectRef: e.subjectRef === undefined ? undefined : e.subjectRef === null ? null : auditSubjectRef(e.subjectRef),
    actor: actor === undefined ? undefined : safeToken(actor),
  }));
}
