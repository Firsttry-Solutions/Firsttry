/**
 * LMR-03 alert delivery engine (ONE engine; reuses the KvStore port, the shared severity vocabulary, the briefing and drift types and the pump step wrapper). Two layers:
 *
 *  1. IN-PRODUCT INBOX (default, no egress): every raised alert is stored create-only in the ALERTING family and read by administrators through ft_alertInbox_v1. Nothing leaves Atlassian.
 *  2. EXTERNAL DELIVERY (optional, DEFAULT OFF): needs ALL of: the deployment flag ENTERPRISE_ALERT_EGRESS exactly 'ON', a delivery adapter wired by the separate manifest variant (variants/alerting-egress),
 *     an administrator-stored destination whose URL lives ONLY in secret storage, and an active/trial licence at dispatch time. The shipped build has no adapter and no manifest egress, so layer 2 cannot run.
 *
 * Failure accounting: every operation returns a structured outcome; a storage failure is a named status, never swallowed. Dispatch retries with a bounded schedule and then dead-letters (kept 30 days).
 * Secrets: the URL is never returned, never logged, never in an error, never in a KVS value, never in the audit event. The status view shows the kind and host only.
 */
import type { KvStore } from '../kvPort';
import type { Clock } from '../sharedContracts';
import { isAlreadyExists } from '../publication';
import { ttlFor, alertInboxKey, alertInboxPrefix, alertOutboxKey, alertOutboxPrefix, alertDeadKey, alertDeadPrefix, alertConfigKey, alertStatsKey, alertRateKey, alertGroupKey } from '../storageKeys';
import { SECRET_KEY_PREFIXES } from '../deletionCoverage';
import { severityRank } from '../severity';
import {
  ALERT_LIMITS, alertIdOf, buildPayload, validateAlertEvent, validateWebhookUrl, DESTINATION_KINDS, MIN_SEVERITIES,
  type AlertConfigRecord, type AlertStats, type DeadLetterRecord, type DestinationKind, type InboxRecord, type OutboxRecord,
} from './model';
import type { Severity } from '../severity';
import { decideFatigue, digestOf, groupIdOf, isGroupState, type DigestLine, type GroupState } from './fatigue';
import { KIND_LABEL, type AlertKind } from './model';

export const ALERT_EGRESS_FLAG = 'ENTERPRISE_ALERT_EGRESS';
export const ALERT_SECRET_KEY = `${SECRET_KEY_PREFIXES.ALERT_WEBHOOK}1`;
export interface AlertSecretPort { get(key: string): Promise<unknown>; set(key: string, value: string): Promise<void>; delete(key: string): Promise<void> }
export type DeliveryResult = { status: 'OK' } | { status: 'RETRYABLE'; code: string } | { status: 'PERMANENT'; code: string } | { status: 'RATE_LIMITED'; retryAfterSec: number | null };
export interface DeliveryPort { post(req: { readonly url: string; readonly body: string; readonly kind: DestinationKind; readonly timeoutMs: number }): Promise<DeliveryResult> }
export interface AlertingDeps {
  readonly kv: KvStore; readonly secrets: AlertSecretPort; readonly clock: Clock;
  readonly env: () => Readonly<Record<string, string | undefined>>;
  /** Present only when the egress variant wires an adapter. Absent in the shipped build. */
  readonly delivery?: DeliveryPort;
  /** Fatigue-control overrides (tests only; the shipped wiring uses the defaults in fatigue.ts). windowMs 0 switches grouping off. */
  readonly fatigue?: { readonly windowMs?: number };
}
export const egressFlagOn = (d: Pick<AlertingDeps, 'env'>): boolean => { try { return d.env()[ALERT_EGRESS_FLAG] === 'ON'; } catch { return false; } };
/** 'OFF' (flag off), 'NO_ADAPTER' (flag on but the egress variant is not deployed), 'AVAILABLE'. */
export const egressState = (d: AlertingDeps): 'OFF' | 'NO_ADAPTER' | 'AVAILABLE' => (!egressFlagOn(d) ? 'OFF' : d.delivery ? 'AVAILABLE' : 'NO_ADAPTER');
const iso = (ms: number): string => new Date(ms).toISOString();
const ttlDays = (n: number) => ({ unit: 'DAYS' as const, value: n });
async function listAll(kv: KvStore, prefix: string, max: number): Promise<{ keys: string[]; truncated: boolean }> {
  const keys: string[] = []; let cursor: string | null = null;
  do { const p = await kv.list(prefix, cursor, 50); keys.push(...p.keys); cursor = p.nextCursor; if (keys.length > max) return { keys: keys.slice(0, max), truncated: true }; } while (cursor);
  return { keys, truncated: false };
}
async function createOnly(kv: KvStore, key: string, value: unknown, ttl: ReturnType<typeof ttlDays>): Promise<'CREATED' | 'EXISTS'> {
  try { await kv.set(key, value, { ttl, failIfExists: true }); return 'CREATED'; } catch (e) { if (isAlreadyExists(e)) return 'EXISTS'; throw e; }
}

// ---- config ----------------------------------------------------------------------------------------------------------------------------------------
export type ConfigRead = { state: 'NONE' } | { state: 'OK'; config: AlertConfigRecord } | { state: 'UNREADABLE' };
const isConfig = (c: unknown): c is AlertConfigRecord => !!c && typeof c === 'object' && (c as AlertConfigRecord).schemaVersion === 1 && Number.isInteger((c as AlertConfigRecord).seq) && typeof (c as AlertConfigRecord).enabled === 'boolean'
  && (DESTINATION_KINDS as readonly string[]).includes((c as AlertConfigRecord).destinationKind) && typeof (c as AlertConfigRecord).host === 'string' && MIN_SEVERITIES.includes((c as AlertConfigRecord).minSeverity);
export async function readConfig(kv: KvStore): Promise<ConfigRead> {
  let v: unknown; try { v = await kv.get(alertConfigKey()); } catch { return { state: 'UNREADABLE' }; }
  if (v === undefined || v === null) return { state: 'NONE' };
  return isConfig(v) ? { state: 'OK', config: v } : { state: 'UNREADABLE' };
}
export type SetResult =
  | { status: 'APPLIED'; config: AlertConfigRecord }
  | { status: 'REFUSED'; code: 'EGRESS_NOT_ENABLED' | 'EGRESS_ADAPTER_NOT_DEPLOYED' | 'STALE_VIEW' | 'CONFIG_UNREADABLE' | 'INVALID_INPUT' | 'URL_REFUSED'; detail?: string }
  | { status: 'FAILED'; code: 'SECRET_WRITE_FAILED' | 'CONFIG_WRITE_FAILED'; secretRolledBack?: boolean };
/** Stores (or replaces) the destination. The URL is validated, written to SECRET storage first, then the non-secret settings; a failure after the secret write removes the secret again and says so. */
export async function setDestination(d: AlertingDeps, i: { kind: unknown; url: unknown; enabled: unknown; minSeverity: unknown; expectedSeq: unknown }): Promise<SetResult> {
  const st = egressState(d);
  if (st === 'OFF') return { status: 'REFUSED', code: 'EGRESS_NOT_ENABLED' };
  if (st === 'NO_ADAPTER') return { status: 'REFUSED', code: 'EGRESS_ADAPTER_NOT_DEPLOYED' };
  if (typeof i.enabled !== 'boolean' || !Number.isInteger(i.expectedSeq) || (i.expectedSeq as number) < 0 || !MIN_SEVERITIES.includes(i.minSeverity as Severity)) return { status: 'REFUSED', code: 'INVALID_INPUT' };
  const v = validateWebhookUrl(i.url, i.kind);
  if (v.ok === false) return { status: 'REFUSED', code: 'URL_REFUSED', detail: v.code };   // the detail is a fixed code, never an echo of the input
  const cur = await readConfig(d.kv);
  if (cur.state === 'UNREADABLE') return { status: 'REFUSED', code: 'CONFIG_UNREADABLE' };
  const seq = cur.state === 'OK' ? cur.config.seq : 0;
  if (i.expectedSeq !== seq) return { status: 'REFUSED', code: 'STALE_VIEW' };
  try { await d.secrets.set(ALERT_SECRET_KEY, v.url); } catch { return { status: 'FAILED', code: 'SECRET_WRITE_FAILED' }; }
  const next: AlertConfigRecord = { schemaVersion: 1, seq: seq + 1, enabled: i.enabled, destinationKind: i.kind as DestinationKind, host: v.host, minSeverity: i.minSeverity as Severity, updatedAtUtc: iso(d.clock.nowMs()) };
  try { await d.kv.set(alertConfigKey(), next); } catch {
    let rolled: boolean; try { await d.secrets.delete(ALERT_SECRET_KEY); const back = await d.secrets.get(ALERT_SECRET_KEY); rolled = back === undefined || back === null; } catch { rolled = false; }
    return { status: 'FAILED', code: 'CONFIG_WRITE_FAILED', secretRolledBack: rolled };
  }
  return { status: 'APPLIED', config: next };
}
export type ClearResult = { status: 'CLEARED' | 'NOTHING_TO_CLEAR'; removedOutbox: number; removedDead: number } | { status: 'PARTIAL'; failed: readonly ('SECRET' | 'CONFIG' | 'OUTBOX' | 'DEAD_LETTERS')[]; removedOutbox: number; removedDead: number } | { status: 'REFUSED'; code: 'STALE_VIEW' };
/** Removes the destination, its secret (verified absent by a direct read), the pending deliveries and the dead letters. Works in every licence state and with the flag off. The inbox is kept (in-product records). */
export async function clearDestination(d: AlertingDeps, expectedSeq?: unknown): Promise<ClearResult> {
  const cur = await readConfig(d.kv);
  if (expectedSeq !== undefined && cur.state === 'OK' && expectedSeq !== cur.config.seq) return { status: 'REFUSED', code: 'STALE_VIEW' };
  const failed: ('SECRET' | 'CONFIG' | 'OUTBOX' | 'DEAD_LETTERS')[] = [];
  let hadSecret = false;
  try { hadSecret = (await d.secrets.get(ALERT_SECRET_KEY)) != null; await d.secrets.delete(ALERT_SECRET_KEY); const back = await d.secrets.get(ALERT_SECRET_KEY); if (back !== undefined && back !== null) failed.push('SECRET'); } catch { failed.push('SECRET'); }
  try { await d.kv.delete(alertConfigKey()); } catch { failed.push('CONFIG'); }
  const wipe = async (prefix: string, tag: 'OUTBOX' | 'DEAD_LETTERS'): Promise<number> => {
    let n = 0; try { const l = await listAll(d.kv, prefix, 10_000); for (const k of l.keys) { await d.kv.delete(k); n++; } if (l.truncated) failed.push(tag); } catch { failed.push(tag); } return n;
  };
  const removedOutbox = await wipe(alertOutboxPrefix(), 'OUTBOX'); const removedDead = await wipe(alertDeadPrefix(), 'DEAD_LETTERS');
  if (failed.length > 0) return { status: 'PARTIAL', failed, removedOutbox, removedDead };
  return { status: cur.state === 'NONE' && !hadSecret && removedOutbox + removedDead === 0 ? 'NOTHING_TO_CLEAR' : 'CLEARED', removedOutbox, removedDead };
}

// ---- raise (inbox always; outbox only when external delivery is fully configured) ------------------------------------------------------------------------
export interface RaiseOutcome { status: 'RAISED' | 'DUPLICATE' | 'REJECTED' | 'STORE_FAILED'; code?: string; alertId?: string; external: 'NOT_CONFIGURED' | 'BELOW_MIN_SEVERITY' | 'QUEUED' | 'ALREADY_QUEUED' | 'QUEUE_FAILED' | 'EGRESS_OFF' | 'SUPPRESSED'; fatigue?: 'SENT' | 'SUPPRESSED' | 'CHANGED' | 'UNTRACKED' }
export async function raiseAlert(d: AlertingDeps, raw: unknown): Promise<RaiseOutcome> {
  const v = validateAlertEvent(raw);
  if (v.ok === false) return { status: 'REJECTED', code: v.code, external: 'NOT_CONFIGURED' };
  const e = v.event; const alertId = alertIdOf(e.kind, e.sourceId);
  const inboxKey = alertInboxKey(e.occurredAtUtc, alertId);
  // read first: a replay (the pump re-harvests every run) must cost a read, not a write attempt; create-only below still closes the race
  let present: unknown; let readOk = true;
  try { present = await d.kv.get(inboxKey); } catch { readOk = false; }   // an unreadable key falls through: create-only decides
  if (readOk && present !== undefined && present !== null) return { status: 'DUPLICATE', alertId, external: 'NOT_CONFIGURED' };
  // fatigue control: group + status. An unreadable group record fails OPEN (the alert is sent) and is reported as UNTRACKED; nothing is ever dropped from the inbox.
  const groupId = groupIdOf(e.kind); let prior: GroupState | null = null; let tracked = true;
  try { const g = await d.kv.get(alertGroupKey(groupId)); if (isGroupState(g)) prior = g; else if (g !== undefined && g !== null) tracked = false; } catch { tracked = false; }
  const decision = tracked ? decideFatigue(prior, e.kind, e, d.clock.nowMs(), d.fatigue ?? {}) : null;
  const suppressedNow = decision?.action === 'SUPPRESS';
  const rec: InboxRecord = { schemaVersion: 1, alertId, kind: e.kind, severity: e.severity, count: e.count, refs: e.refs, occurredAtUtc: e.occurredAtUtc, raisedAtUtc: iso(d.clock.nowMs()), acknowledgedAtUtc: null, groupId, ...(suppressedNow ? { suppressed: true } : {}), ...(decision?.action === 'CHANGED' ? { changed: true } : {}) };
  // CRASH SAFETY: the external delivery is queued BEFORE the inbox record (create-only, keyed by the deterministic alert id). A crash between the two writes leaves the entry queued; the replay finds the inbox
  // record absent, recomputes the same decision, sees ALREADY_QUEUED and writes the inbox record: delivery is queued exactly once. (The reverse order lost the delivery: a replay saw the inbox record and stopped.)
  let external: RaiseOutcome['external'];
  if (suppressedNow) external = 'SUPPRESSED';
  else if (egressState(d) !== 'AVAILABLE') external = egressFlagOn(d) ? 'NOT_CONFIGURED' : 'EGRESS_OFF';
  else {
    const cfg = await readConfig(d.kv);
    if (cfg.state !== 'OK' || !cfg.config.enabled) external = 'NOT_CONFIGURED';
    else if (severityRank(e.severity) < severityRank(cfg.config.minSeverity)) external = 'BELOW_MIN_SEVERITY';
    else {
      const ob: OutboxRecord = { schemaVersion: 1, alertId, event: e, queuedAtUtc: iso(d.clock.nowMs()), attempts: 0, nextAttemptAtUtc: iso(d.clock.nowMs()), lastCode: null };
      try { external = (await createOnly(d.kv, alertOutboxKey(alertId), ob, ttlDays(ALERT_LIMITS.outboxTtlDays))) === 'CREATED' ? 'QUEUED' : 'ALREADY_QUEUED'; } catch { external = 'QUEUE_FAILED'; }
    }
  }
  let created: 'CREATED' | 'EXISTS';
  try { created = await createOnly(d.kv, inboxKey, rec, ttlFor('ALERTING')); } catch { return { status: 'STORE_FAILED', code: 'INBOX_WRITE_FAILED', alertId, external }; }
  let fatigue: NonNullable<RaiseOutcome['fatigue']> = decision ? (decision.action === 'SUPPRESS' ? 'SUPPRESSED' : decision.action === 'CHANGED' ? 'CHANGED' : 'SENT') : 'UNTRACKED';
  if (created === 'CREATED' && decision && decision.action !== 'SUPPRESS') { try { await d.kv.set(alertGroupKey(groupId), decision.next, { ttl: ttlFor('ALERTING') }); } catch { fatigue = 'UNTRACKED'; } }   // counted only for a newly stored alert, so a replay never double-counts
  return { status: created === 'CREATED' ? 'RAISED' : 'DUPLICATE', alertId, external, fatigue };
}

// ---- inbox -----------------------------------------------------------------------------------------------------------------------------------------
const isInbox = (r: unknown): r is InboxRecord => !!r && typeof r === 'object' && (r as InboxRecord).schemaVersion === 1 && typeof (r as InboxRecord).alertId === 'string' && typeof (r as InboxRecord).kind === 'string';
export type InboxList = { status: 'OK'; items: readonly InboxRecord[]; total: number; unacknowledged: number; unreadable: number; truncated: boolean; criticalUnresolved: number; critical: readonly InboxRecord[]; groups: readonly DigestLine[];
  /** G10 escalation (derived at read time, nothing is stored or sent): reminders still unacknowledged after REMINDER_ESCALATION_MS. Absent `nowMs`: not computed (null), never zero. */
  reminderEscalation: { readonly afterMs: number; readonly count: number; readonly alerts: readonly InboxRecord[] } | null } | { status: 'UNAVAILABLE' };
export const REMINDER_ESCALATION_MS = 3 * 86_400_000;
export async function listInbox(d: Pick<AlertingDeps, 'kv'>, limit: unknown, nowMs?: number): Promise<InboxList> {
  const n = Number.isInteger(limit) && (limit as number) > 0 ? Math.min(limit as number, ALERT_LIMITS.inboxListMax) : 20;
  try {
    const l = await listAll(d.kv, alertInboxPrefix(), ALERT_LIMITS.inboxScanMax);
    const keys = l.keys.slice().sort().reverse();   // keys are time-ordered
    const items: InboxRecord[] = []; const critical: InboxRecord[] = []; const valid: InboxRecord[] = []; let unreadable = 0; let unack = 0; let critTotal = 0;
    for (const k of keys) {
      const r = await d.kv.get(k); if (!isInbox(r)) { unreadable++; continue; } valid.push(r); if (r.acknowledgedAtUtc === null) unack++; if (items.length < n) items.push(r);
      if (r.severity === 'CRITICAL' && r.acknowledgedAtUtc === null) { critTotal++; if (critical.length < ALERT_LIMITS.inboxListMax) critical.push(r); }   // unresolved CRITICAL alerts are listed separately, so newer low-severity alerts can never push them out of view
    }
    const esc = typeof nowMs === 'number' && Number.isFinite(nowMs) ? valid.filter((r) => r.kind === 'REVIEW_REMINDER' && r.acknowledgedAtUtc === null && Number.isFinite(Date.parse(r.raisedAtUtc)) && nowMs - Date.parse(r.raisedAtUtc) >= REMINDER_ESCALATION_MS) : null;
    return { status: 'OK', items, total: keys.length, unacknowledged: unack, unreadable, truncated: l.truncated, criticalUnresolved: critTotal, critical, reminderEscalation: esc === null ? null : { afterMs: REMINDER_ESCALATION_MS, count: esc.length, alerts: esc.slice(0, ALERT_LIMITS.inboxListMax) }, groups: digestOf(valid, (k) => KIND_LABEL[k as AlertKind] ?? 'Alert') };
  } catch { return { status: 'UNAVAILABLE' }; }
}
export type AckResult = { status: 'ACKNOWLEDGED' | 'ALREADY_ACKNOWLEDGED' | 'NOT_FOUND' | 'FAILED' };
export async function acknowledgeAlert(d: AlertingDeps, alertId: unknown): Promise<AckResult | { status: 'INVALID_INPUT' }> {
  if (typeof alertId !== 'string' || !/^[0-9a-f]{24}$/.test(alertId)) return { status: 'INVALID_INPUT' };
  try {
    const l = await listAll(d.kv, alertInboxPrefix(), ALERT_LIMITS.inboxScanMax);
    const key = l.keys.find((k) => k.endsWith(`-${alertId}`)); if (!key) return { status: 'NOT_FOUND' };
    const r = await d.kv.get(key); if (!isInbox(r)) return { status: 'NOT_FOUND' };
    if (r.acknowledgedAtUtc !== null) return { status: 'ALREADY_ACKNOWLEDGED' };
    await d.kv.set(key, { ...r, acknowledgedAtUtc: iso(d.clock.nowMs()) }, { ttl: ttlFor('ALERTING') });   // no actor is recorded: the acknowledgement carries no personal data
    return { status: 'ACKNOWLEDGED' };
  } catch { return { status: 'FAILED' }; }
}
/** Bounded retention: when the inbox exceeds its cap the oldest records are removed (TTL is the primary control). */
export async function trimInbox(d: Pick<AlertingDeps, 'kv'>): Promise<{ removed: number; failed: number }> {
  let removed = 0; let failed = 0;
  const l = await listAll(d.kv, alertInboxPrefix(), ALERT_LIMITS.inboxScanMax); const keys = l.keys.slice().sort();
  let over = keys.length - ALERT_LIMITS.inboxCap;
  for (let i = 0; i < keys.length && over > 0; i++) {   // oldest first; an unresolved CRITICAL alert is never trimmed (the cap is a soft bound for those)
    try { const r = await d.kv.get(keys[i]); if (isInbox(r) && r.severity === 'CRITICAL' && r.acknowledgedAtUtc === null) { continue; } await d.kv.delete(keys[i]); removed++; over--; } catch { failed++; over--; }
  }
  return { removed, failed };
}

// ---- dispatch --------------------------------------------------------------------------------------------------------------------------------------
export interface DispatchOutcome {
  status: 'EGRESS_OFF' | 'NO_ADAPTER' | 'NOT_CONFIGURED' | 'DESTINATION_UNUSABLE' | 'DONE' | 'PARTIAL';
  sent: number; retried: number; deadLettered: number; deferred: number; rateLimited: number; storageFailures: number; statsWriteFailed: boolean; reason?: string;
}
const zero = (status: DispatchOutcome['status'], reason?: string): DispatchOutcome => ({ status, sent: 0, retried: 0, deadLettered: 0, deferred: 0, rateLimited: 0, storageFailures: 0, statsWriteFailed: false, ...(reason ? { reason } : {}) });
const isOutbox = (r: unknown): r is OutboxRecord => !!r && typeof r === 'object' && (r as OutboxRecord).schemaVersion === 1 && typeof (r as OutboxRecord).alertId === 'string' && !!validateAlertEvent((r as OutboxRecord).event).ok && Number.isInteger((r as OutboxRecord).attempts);
const TIMEOUT_MS = 5000;
/** The caller (pump step) has already applied the premium work gate. This function refuses by itself when the flag, adapter, destination or secret is missing. */
export async function dispatchDue(d: AlertingDeps): Promise<DispatchOutcome> {
  const st = egressState(d);
  if (st === 'OFF') return zero('EGRESS_OFF'); if (st === 'NO_ADAPTER') return zero('NO_ADAPTER');
  const cfg = await readConfig(d.kv);
  if (cfg.state === 'UNREADABLE') return zero('DESTINATION_UNUSABLE', 'CONFIG_UNREADABLE');
  if (cfg.state === 'NONE' || !cfg.config.enabled) return zero('NOT_CONFIGURED');
  let url: string;
  try {
    const s = await d.secrets.get(ALERT_SECRET_KEY);
    const v = validateWebhookUrl(s, cfg.config.destinationKind);   // re-validated on every use: a tampered or stale stored value is never posted to
    if (v.ok === false) return zero('DESTINATION_UNUSABLE', `SECRET_${v.code}`);
    url = v.url;
  } catch { return zero('DESTINATION_UNUSABLE', 'SECRET_UNREADABLE'); }
  const out = zero('DONE'); const o = out as { -readonly [K in keyof DispatchOutcome]: DispatchOutcome[K] };
  const now = d.clock.nowMs(); const hour = Math.floor(now / 3_600_000);
  let used: number; try { const r = await d.kv.get(alertRateKey(hour)); used = typeof r === 'number' && Number.isInteger(r) && r >= 0 ? r : 0; } catch { used = ALERT_LIMITS.maxPerHour; o.storageFailures++; }   // an unreadable counter fails CLOSED (no sends)
  let keys: string[]; try { keys = (await listAll(d.kv, alertOutboxPrefix(), 500)).keys.sort(); } catch { o.storageFailures++; o.status = 'PARTIAL'; return o; }
  let processed = 0; let lastFailure: string | null = null; let lastSuccess: string | null = null;
  for (const key of keys) {
    if (processed >= ALERT_LIMITS.batch) { o.deferred++; continue; }
    let rec: unknown; try { rec = await d.kv.get(key); } catch { o.storageFailures++; continue; }
    if (rec === undefined || rec === null) continue;   // delivered/removed by a concurrent run
    if (!isOutbox(rec)) { try { await d.kv.delete(key); } catch { o.storageFailures++; } o.storageFailures++; continue; }   // a malformed record is removed AND counted
    const ob = rec;
    if (now - Date.parse(ob.queuedAtUtc) > ALERT_LIMITS.outboxMaxAgeMs) { if (await toDead(d, ob, 'EXPIRED', now)) o.deadLettered++; else o.storageFailures++; lastFailure = 'EXPIRED'; continue; }
    if (Date.parse(ob.nextAttemptAtUtc) > now) { o.deferred++; continue; }
    if (used >= ALERT_LIMITS.maxPerHour) { o.rateLimited++; continue; }
    used++; processed++;
    try { await d.kv.set(alertRateKey(hour), used, { ttl: ttlDays(1) }); } catch { o.storageFailures++; }
    let res: DeliveryResult;
    try { res = await d.delivery!.post({ url, body: buildPayload(cfg.config.destinationKind, ob.alertId, ob.event), kind: cfg.config.destinationKind, timeoutMs: TIMEOUT_MS }); } catch { res = { status: 'RETRYABLE', code: 'ADAPTER_THREW' }; }
    if (res.status === 'OK') { try { await d.kv.delete(key); o.sent++; lastSuccess = iso(now); } catch { o.storageFailures++; } continue; }   // a failed delete means the entry stays and is retried: delivery is at-least-once, receivers dedupe on alertId
    const code = res.status === 'RATE_LIMITED' ? 'RATE_LIMITED' : res.code; lastFailure = code;
    const attempts = ob.attempts + 1;
    if (res.status === 'PERMANENT' || attempts >= ALERT_LIMITS.maxAttempts) { if (await toDead(d, { ...ob, attempts }, code, now)) o.deadLettered++; else o.storageFailures++; continue; }
    const delay = res.status === 'RATE_LIMITED' && res.retryAfterSec !== null ? Math.min(Math.max(res.retryAfterSec * 1000, 60_000), 3_600_000) : ALERT_LIMITS.retryDelaysMs[Math.min(attempts - 1, ALERT_LIMITS.retryDelaysMs.length - 1)];
    try { await d.kv.set(key, { ...ob, attempts, nextAttemptAtUtc: iso(now + delay), lastCode: code }, { ttl: ttlDays(ALERT_LIMITS.outboxTtlDays) }); o.retried++; } catch { o.storageFailures++; }
  }
  if (o.sent + o.deadLettered + o.retried > 0) {
    try {
      const prev = (await d.kv.get(alertStatsKey())) as Partial<AlertStats> | undefined;
      const next: AlertStats = { sent: (prev?.sent ?? 0) + o.sent, deadLettered: (prev?.deadLettered ?? 0) + o.deadLettered, lastSuccessAtUtc: lastSuccess ?? prev?.lastSuccessAtUtc ?? null, lastFailureCode: lastFailure ?? prev?.lastFailureCode ?? null, lastFailureAtUtc: lastFailure ? iso(now) : prev?.lastFailureAtUtc ?? null };
      await d.kv.set(alertStatsKey(), next);
    } catch { o.statsWriteFailed = true; }
  }
  if (o.storageFailures > 0 || o.statsWriteFailed) o.status = 'PARTIAL';
  return o;
}
async function toDead(d: AlertingDeps, ob: OutboxRecord, reasonCode: string, now: number): Promise<boolean> {
  const dead: DeadLetterRecord = { schemaVersion: 1, alertId: ob.alertId, kind: ob.event.kind, severity: ob.event.severity, count: ob.event.count, queuedAtUtc: ob.queuedAtUtc, deadAtUtc: iso(now), attempts: ob.attempts, reasonCode };
  try { await createOnly(d.kv, alertDeadKey(ob.alertId), dead, ttlDays(ALERT_LIMITS.deadTtlDays)); await d.kv.delete(alertOutboxKey(ob.alertId)); return true; } catch { return false; }   // not moved = stays queued and is counted as a storage failure
}

// ---- status (for the administrator view; no secret, no URL) ------------------------------------------------------------------------------------------
export async function alertStatus(d: AlertingDeps) {
  const cfg = await readConfig(d.kv);
  let secretPresent: boolean | null; try { secretPresent = (await d.secrets.get(ALERT_SECRET_KEY)) != null; } catch { secretPresent = null; }
  let pending: number | null; let dead: number | null; let stats: AlertStats | null = null;
  try { pending = (await listAll(d.kv, alertOutboxPrefix(), 1000)).keys.length; dead = (await listAll(d.kv, alertDeadPrefix(), 1000)).keys.length; const s = await d.kv.get(alertStatsKey()); stats = s && typeof s === 'object' ? (s as AlertStats) : null; } catch { pending = null; dead = null; }
  return {
    egress: egressState(d), configState: cfg.state,
    destination: cfg.state === 'OK' ? { kind: cfg.config.destinationKind, maskedDestination: `https://${cfg.config.host}/…`, enabled: cfg.config.enabled, minSeverity: cfg.config.minSeverity, updatedAtUtc: cfg.config.updatedAtUtc, seq: cfg.config.seq } : null,
    seq: cfg.state === 'OK' ? cfg.config.seq : 0, secretPresent, pending, deadLetters: dead, stats,
  };
}
