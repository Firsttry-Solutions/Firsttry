/**
 * Persistent audit store (R76 C1) over the ftgov governance store (conditional transactions) and the KvStore (listing and deletion only). No Forge import.
 * Design and decisions: docs/enterprise/AUDIT_PERSISTENCE_R76.md. Append = ONE transaction {event create-only, idempotency marker create-only, head compare-and-set [, attribution link create-only]}.
 * Appending, reading, reconciling and trimming emit NO audit events (no recursion); counters are returned for status only.
 */
import { randomBytes } from 'node:crypto';
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import type { KvStore } from '../../domain/enterprise/kvPort';
import {
  GENESIS_HASH, MAX_PAGE, auditEventId, buildEntry, coverageOf, parseEntry, parseHead, scopeDigestOf, validateAuditInput, verifyAuditChain,
  type AuditAppendInput, type AuditAppendResult, type AuditHead, type AuditPage, type AuditPort, type AuditReader, type AuditRecordView, type ChainProblem,
} from '../../domain/enterprise/auditEvent';
import { bindAttribution, isTombstone, parseAttributionCell, verifyAttribution, type AttributionBinder } from '../../domain/enterprise/auditAttribution';
import { AUDIT_LINK_PREFIX, AUDIT_PENDING_PREFIX, auditEventKey, auditHeadKey, auditLinkKey, auditMarkerKey, auditPendingKey, auditStatsKey } from '../../domain/enterprise/storageKeys';
import { AUDIT_CAP_MIN, AUDIT_RETENTION_DEFAULTS, AUDIT_TTL_DEFAULT_DAYS, AUDIT_TTL_MIN_DAYS, DAY_MS, parseRetentionStats, retentionView, trimAgeDays, validateRetentionSettings, type AuditRetentionSettings, type RetentionView } from '../../domain/enterprise/auditRetention';
import { parseUtcIso } from '../../domain/enterprise/canonical';

export interface AuditStorePorts {
  readonly store: GovernanceStore; readonly kv: Pick<KvStore, 'list' | 'delete'>; readonly binder: AttributionBinder | null;
  /** Random bytes for attribution nonces (injected; no ambient randomness). */
  readonly random?: (n: number) => Uint8Array; readonly nowMs: () => number;
  /** Hard cap of retained events (default AUDIT_MAX_RECORDS; tests lower it). */
  readonly maxRecords?: number;
  /** R76 AUDIT3: the customer-configured retention (ttl days, cap). Absent / unreadable / invalid: the defaults (never an unbounded retention). */
  readonly retention?: () => Promise<AuditRetentionSettings>;
  /** Test hook: runs inside append after the head was read and before the transaction (concurrency injection). Production: absent. */
  readonly beforeCommit?: () => Promise<void> | void;
}
export const AUDIT_PENDING_GRACE_MS = 15 * 60_000;
export const AUDIT_TRIM_BATCH = 50;
/** Trim rounds per maintenance run (each round is one head transaction + at most AUDIT_TRIM_BATCH events). */
export const AUDIT_TRIM_ROUNDS = 10;
export const AUDIT_RECONCILE_BATCH = 25;
const ATTEMPTS = 8;
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const GENESIS: AuditHead = Object.freeze({ v: 1, seq: 0, headHash: GENESIS_HASH, firstSeq: 1, baseHash: GENESIS_HASH, firstAtUtc: '1970-01-01T00:00:00.000Z', truncated: false, count: 0 });

export interface PendingIntent { v: 1; class: 'MANDATORY'; kind: string; subjectRef: string | null; operationId: string; reasonCode: string | null; intentAtUtc: string; actorRef: string | null;
  /** OUTBOX: the mutation is KNOWN to have completed with this outcome (a system step whose append failed): reconcile appends it as is, with no grace window and never as INTERRUPTED. */
  done?: 'ALLOWED' | 'FAILED' }
const parsePending = (text: string): PendingIntent | null => { try { const o = JSON.parse(text); return o && o.v === 1 && o.class === 'MANDATORY' && typeof o.kind === 'string' && typeof o.operationId === 'string' && typeof o.intentAtUtc === 'string' && parseUtcIso(o.intentAtUtc) !== null && (o.actorRef === null || typeof o.actorRef === 'string') && (o.done === undefined || o.done === 'ALLOWED' || o.done === 'FAILED') ? o as PendingIntent : null; } catch { return null; } };

export interface AuditStore extends AuditPort, AuditReader {
  /** Records the intent of a MANDATORY operation BEFORE its mutation. Failure = the caller must refuse the operation (fail closed). Idempotent per operation. */
  beginIntent(input: AuditAppendInput): Promise<{ ok: true } | { ok: false; code: string }>;
  /** OUTBOX for an operation that has ALREADY completed (system steps): persists the known outcome so the maintenance appends it idempotently. Not intent-first: use only where the mutation is itself a durable record. */
  outbox(input: AuditAppendInput): Promise<{ ok: true } | { ok: false; code: string }>;
  /** Removes the intent after a successful append (best effort: a leftover intent whose event exists is cleaned by reconcile). */
  clearIntent(input: AuditAppendInput): Promise<{ ok: true } | { ok: false; code: string }>;
  /** Maintenance: appends events for stale intents (outcome INTERRUPTED, completion unknown), removes satisfied intents, trims beyond the retention cap. Idempotent, bounded. */
  reconcile(tenantId: string): Promise<{ appended: number; cleared: number; trimmed: number; pending: number; failed: number }>;
  pendingCount(): Promise<number>;
  /** Read-only head of the trail (sequence, head hash, count), or null when it cannot be read: used to PIN the audit ledger in a signed export. */
  /** Pending-intent count, or null when the intents cannot be listed (UNKNOWN, never 0). */
  pendingCountOrNull(opts?: { excludeKinds?: readonly string[] }): Promise<number | null>;
  /** The head of the IMMUTABLE prefix of events that occurred at or before `endUtc` (null: unreadable). Stable while later events are appended: used to pin the audit ledger of an export whose period has ended. */
  headAsOf(endUtc: string): Promise<{ seq: number; headHash: string; count: number } | null>;
  head(): Promise<{ seq: number; headHash: string; count: number } | null>;
  /** R76 AUDIT3: the computed retention (effective days, drops, projection, warning, cost) from the stored head, counters and the ENFORCED settings. Reads only; emits no event. */
  retentionStatus(): Promise<RetentionView | { status: 'UNAVAILABLE'; code: string }>;
  /** Identity erasure: tombstones attribution links (and clears pending intents' actor) for one pseudonym (null = all). Emits exactly one non-identifying event when anything changed. */
  scrubAttribution(tenantId: string, ref: string | null, operationId: string): Promise<{ links: number; pending: number; conflicts: number; unreadable?: number }>;
  countAttribution(ref: string | null): Promise<{ links: number; pending: number; unreadable: number }>;
  /** Population scan of the erasure path: pseudonym -> number of audit attribution links and pending intents naming it (counts only). */
  attributionPopulation(): Promise<{ byRef: Map<string, number>; unreadable: number; complete: boolean }>;
}

export function createAuditStore(p: AuditStorePorts): AuditStore {
  const settings = async (): Promise<AuditRetentionSettings> => { const fixed = p.maxRecords !== undefined ? { ttlDays: AUDIT_TTL_DEFAULT_DAYS, cap: p.maxRecords } : AUDIT_RETENTION_DEFAULTS; if (!p.retention) return fixed; try { const v = validateRetentionSettings(await p.retention()); return v.ok ? v.value : fixed; } catch { return fixed; } };   // an unreadable or invalid setting enforces the defaults, never an unbounded retention
  const random = p.random ?? ((n: number) => new Uint8Array(randomBytes(n)));
  const readHead = async (): Promise<{ head: AuditHead; version: number | null } | 'UNREADABLE'> => {
    const c = await p.store.get(auditHeadKey()); if (c === null) return { head: GENESIS, version: null };
    let o: unknown; try { o = JSON.parse(c.value); } catch { return 'UNREADABLE'; }
    const h = parseHead(o); return h === null ? 'UNREADABLE' : { head: h, version: c.version };
  };
  /** Structured read: ABSENT (no cell) is distinct from UNREADABLE (a cell that does not parse or validate). */
  const readEntryOutcome = async (seq: number) => {
    const c = await p.store.get(auditEventKey(seq)); if (c === null) return { status: 'ABSENT' as const };
    try { const e = parseEntry(JSON.parse(c.value)); return e ? { status: 'OK' as const, entry: e } : { status: 'UNREADABLE' as const }; } catch { return { status: 'UNREADABLE' as const }; }
  };
  const readEntry = async (seq: number) => { const o = await readEntryOutcome(seq); return o.status === 'OK' ? o.entry : null; };

  async function append(input: AuditAppendInput): Promise<AuditAppendResult> {
    const bad = validateAuditInput(input); if (bad) return { status: 'REFUSED', code: bad };
    const eventId = auditEventId(input.class, input.kind, input.operationId);
    try {
      for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
        const m = await p.store.get(auditMarkerKey(eventId));
        if (m !== null) { const seq = (JSON.parse(m.value) as { seq: number }).seq; const eo = await readEntryOutcome(seq); return eo.status === 'OK' ? { status: 'REPLAY', eventId, seq, entryHash: eo.entry.entryHash } : { status: 'UNAVAILABLE', code: eo.status === 'UNREADABLE' ? 'MARKER_EVENT_UNREADABLE' : 'MARKER_WITHOUT_EVENT' }; }
        const h = await readHead(); if (h === 'UNREADABLE') return { status: 'UNAVAILABLE', code: 'HEAD_UNREADABLE' };   // never fork a chain we cannot read
        const entry = buildEntry(input, { seq: h.head.seq, hash: h.head.headHash });
        const next: AuditHead = { v: 1, seq: entry.seq, headHash: entry.entryHash, firstSeq: h.head.firstSeq, baseHash: h.head.baseHash, firstAtUtc: h.version === null ? entry.occurredAtUtc : h.head.firstAtUtc, truncated: h.head.truncated, count: h.head.count + 1 };
        const writes = [
          { key: auditEventKey(entry.seq), expectVersion: null, value: JSON.stringify(entry) },
          { key: auditMarkerKey(eventId), expectVersion: null, value: JSON.stringify({ seq: entry.seq }) },
          { key: auditHeadKey(), expectVersion: h.version, value: JSON.stringify(next) },
        ];
        let unattributed = false;
        const actor = input.attribution && input.attribution.kind === 'PSEUDONYM' ? input.attribution.ref : null;
        if (actor !== null && p.binder) { try { const l = bindAttribution({ scopeDigest: entry.scope, eventId, entryHash: entry.entryHash, actorRef: actor, nonceHex: hex(random(16)) }, p.binder); if (l) writes.push({ key: auditLinkKey(eventId), expectVersion: null, value: JSON.stringify(l) }); else unattributed = true; } catch { unattributed = true; /* binding key unavailable: the event is recorded UNATTRIBUTED (never a failed audit, never an unbound link) */ } }
        if (p.beforeCommit) await p.beforeCommit();
        const t = await p.store.transact(writes);
        if (t.status === 'COMMITTED') return unattributed ? { status: 'APPENDED', eventId, seq: entry.seq, entryHash: entry.entryHash, unattributed: true } : { status: 'APPENDED', eventId, seq: entry.seq, entryHash: entry.entryHash };
      }
      return { status: 'UNAVAILABLE', code: 'CONFLICT_EXHAUSTED' };
    } catch { return { status: 'UNAVAILABLE', code: 'STORAGE_ERROR' }; }
  }

  async function retentionOf(h: Exclude<Awaited<ReturnType<typeof readHead>>, 'UNREADABLE'>): Promise<RetentionView> {
    let stats = parseRetentionStats(null); try { const c = await p.store.get(auditStatsKey()); stats = parseRetentionStats(c ? c.value : null); } catch { stats = parseRetentionStats(null); /* counters unreadable: the explicit empty counters are used; the head's own truncation flag still raises the warning */ }
    return retentionView({ settings: await settings(), head: h.version === null ? null : h.head, stats, nowMs: p.nowMs() });
  }
  const withRetention = <T extends { statement: string }>(cov: T, view: RetentionView): T & { retention: RetentionView } => ({ ...cov, retention: view, statement: view.warningText ? `${cov.statement} RETENTION WARNING: ${view.warningText}` : cov.statement });

  async function page(q: { tenantId: string; cursor?: string | null; limit?: number; fromUtc?: string; toUtc?: string }): Promise<AuditPage | { status: 'UNAVAILABLE'; code: string }> {
    if (typeof q?.tenantId !== 'string' || q.tenantId === '') return { status: 'UNAVAILABLE', code: 'SCOPE_INVALID' };
    const limit = Math.min(Math.max(Number.isInteger(q.limit) ? (q.limit as number) : 50, 1), MAX_PAGE);
    try {
      const h = await readHead(); if (h === 'UNREADABLE') return { status: 'UNAVAILABLE', code: 'HEAD_UNREADABLE' };
      const pending = await countPending();
      const scope = scopeDigestOf(q.tenantId);
      const view = await retentionOf(h);
      const cov = withRetention(coverageOf(h.version === null ? null : h.head, pending), view);
      if (h.version === null) return { records: [], nextCursor: null, coverage: cov, chain: { verified: true, problems: [] } };
      const start = q.cursor ? Number(q.cursor) : h.head.firstSeq;
      if (!Number.isInteger(start) || start < h.head.firstSeq || start > h.head.seq + 1) return { status: 'UNAVAILABLE', code: 'CURSOR_INVALID' };
      let anchor = { seq: h.head.firstSeq - 1, hash: h.head.baseHash };
      if (start > h.head.firstSeq) { const prev = await readEntry(start - 1); if (!prev) return { records: [], nextCursor: null, coverage: cov, chain: { verified: false, problems: ['OMISSION'] } }; anchor = { seq: prev.seq, hash: prev.entryHash }; }
      const raws: unknown[] = []; const end = Math.min(h.head.seq, start + limit - 1); const problems = new Set<ChainProblem>();
      for (let s = start; s <= end; s++) { const c = await p.store.get(auditEventKey(s)); if (c === null) { problems.add('OMISSION'); break; } try { raws.push(JSON.parse(c.value)); } catch { problems.add('ENTRY_INVALID'); break; } }
      const full = start === h.head.firstSeq && end === h.head.seq;
      const v = verifyAuditChain(raws, anchor, scope, full ? h.head : null);
      v.problems.forEach((x) => problems.add(x));
      const records: AuditRecordView[] = [];
      for (const r of raws.slice(0, v.verified)) {
        const e = parseEntry(r) as NonNullable<ReturnType<typeof parseEntry>>;
        if ((q.fromUtc && e.occurredAtUtc < q.fromUtc) || (q.toUtc && e.occurredAtUtc > q.toUtc)) continue;
        const cell = await p.store.get(auditLinkKey(e.eventId));
        let attribution: AuditRecordView['attribution'] = 'NONE';
        if (cell !== null) { let o: unknown = null; try { o = JSON.parse(cell.value); } catch { o = 'x'; } attribution = p.binder ? verifyAttribution(o, e, scope, p.binder) : (parseAttributionCell(o) && isTombstone(parseAttributionCell(o) as never) ? 'ERASED' : 'UNVERIFIED'); }
        records.push({ ...e, attribution });
      }
      return { records, nextCursor: end < h.head.seq ? String(end + 1) : null, coverage: cov, chain: { verified: problems.size === 0, problems: [...problems].sort() } };
    } catch { return { status: 'UNAVAILABLE', code: 'STORAGE_ERROR' }; }
  }

  async function listAll(prefix: string, f: (key: string) => Promise<void>, max = 2000): Promise<boolean> {
    let cursor: string | null = null, n = 0;
    do { const pg = await p.kv.list(prefix, cursor, 50); for (const k of pg.keys) { if (++n > max) return false; await f(k); } cursor = pg.nextCursor; } while (cursor !== null);
    return true;
  }
  type PendingOutcome = { ok: true; n: number } | { ok: false; code: string };
  async function countPendingOutcome(): Promise<PendingOutcome> { try { let n = 0; await listAll(AUDIT_PENDING_PREFIX, async () => { n++; }); return { ok: true, n }; } catch { return { ok: false, code: 'PENDING_UNREADABLE' }; } }
  /** The head as of `endUtc`, or `{ unavailable: code }` when the chain cannot be read (never a bare null). */
  async function headAsOfRead(endUtc: string): Promise<{ seq: number; headHash: string; count: number } | { unavailable: string }> {
      try {
        const h = await readHead(); if (h === 'UNREADABLE') return { unavailable: 'HEAD_UNREADABLE' }; if (h.head.seq === 0) return { seq: 0, headHash: h.head.headHash, count: 0 };
        const end = Date.parse(endUtc); if (!Number.isFinite(end)) return { unavailable: 'END_INVALID' };
        let lo = h.head.firstSeq, hi = h.head.seq, best: { seq: number; headHash: string } | null = null;
        while (lo <= hi) { const mid = Math.floor((lo + hi) / 2); const eo = await readEntryOutcome(mid); if (eo.status !== 'OK') return { unavailable: eo.status === 'UNREADABLE' ? 'ENTRY_UNREADABLE' : 'ENTRY_MISSING' }; const e = eo.entry; if (Date.parse(e.occurredAtUtc) <= end) { best = { seq: mid, headHash: e.entryHash }; lo = mid + 1; } else hi = mid - 1; }
        return best === null ? { seq: h.head.firstSeq - 1, headHash: h.head.baseHash, count: 0 } : { seq: best.seq, headHash: best.headHash, count: best.seq - h.head.firstSeq + 1 };
      } catch { return { unavailable: 'STORAGE_ERROR' }; }
  }
  async function pendingExcluding(excludeKinds: readonly string[]): Promise<PendingOutcome> {
    try { let n = 0; await listAll(AUDIT_PENDING_PREFIX, async (k) => { const c = await p.store.get(k); const it = c ? parsePending(c.value) : null; if (c && !it) { n++; return; } if (it && excludeKinds.includes(it.kind)) return; n++; }); return { ok: true, n }; } catch { return { ok: false, code: 'PENDING_UNREADABLE' }; }   // an unreadable cell counts as pending (never hidden)
  }
  async function countPending(): Promise<number | null> { const o = await countPendingOutcome(); return o.ok ? o.n : null; }

  return {
    append, page,
    async beginIntent(i) {
      const bad = validateAuditInput(i); if (bad) return { ok: false, code: bad };
      if (i.class !== 'MANDATORY') return { ok: false, code: 'CLASS_INVALID' };
      const eventId = auditEventId(i.class, i.kind, i.operationId);
      const actor = i.attribution && i.attribution.kind === 'PSEUDONYM' ? i.attribution.ref : null;
      const v: PendingIntent = { v: 1, class: 'MANDATORY', kind: i.kind, subjectRef: i.subjectRef, operationId: i.operationId, reasonCode: i.reasonCode ?? null, intentAtUtc: i.occurredAtUtc, actorRef: actor };
      try {
        const t = await p.store.transact([{ key: auditPendingKey(eventId), expectVersion: null, value: JSON.stringify(v) }]);
        if (t.status === 'COMMITTED') return { ok: true };
        return (await p.store.get(auditPendingKey(eventId))) !== null || (await p.store.get(auditMarkerKey(eventId))) !== null ? { ok: true } : { ok: false, code: 'INTENT_CONFLICT' };   // replay of the same operation
      } catch { return { ok: false, code: 'STORAGE_ERROR' }; }
    },
    async outbox(i) {
      const bad = validateAuditInput(i); if (bad) return { ok: false, code: bad };
      if (i.class !== 'MANDATORY' || (i.outcome !== 'ALLOWED' && i.outcome !== 'FAILED')) return { ok: false, code: 'CLASS_INVALID' };
      const eventId = auditEventId(i.class, i.kind, i.operationId);
      const v: PendingIntent = { v: 1, class: 'MANDATORY', kind: i.kind, subjectRef: i.subjectRef, operationId: i.operationId, reasonCode: i.reasonCode ?? null, intentAtUtc: i.occurredAtUtc, actorRef: null, done: i.outcome };
      try {
        const t = await p.store.transact([{ key: auditPendingKey(eventId), expectVersion: null, value: JSON.stringify(v) }]);
        if (t.status === 'COMMITTED') return { ok: true };
        return (await p.store.get(auditPendingKey(eventId))) !== null || (await p.store.get(auditMarkerKey(eventId))) !== null ? { ok: true } : { ok: false, code: 'INTENT_CONFLICT' };
      } catch { return { ok: false, code: 'STORAGE_ERROR' }; }
    },
    async clearIntent(i) { try { await p.kv.delete(auditPendingKey(auditEventId(i.class, i.kind, i.operationId))); return { ok: true as const }; } catch { return { ok: false as const, code: 'INTENT_NOT_CLEARED' }; /* reconcile removes a leftover intent whose event exists */ } },
    async pendingCount() { return (await countPending()) ?? 0; },
    async pendingCountOrNull(opts) {
      if (!opts?.excludeKinds || opts.excludeKinds.length === 0) return countPending();
      const o = await pendingExcluding(opts.excludeKinds); return o.ok ? o.n : null;
    },
    async headAsOf(endUtc) { const r = await headAsOfRead(endUtc); return 'unavailable' in r ? null : r; },
    async head() { const h = await readHead(); return h === 'UNREADABLE' ? null : { seq: h.head.seq, headHash: h.head.headHash, count: h.head.count }; },
    async retentionStatus() { try { const h = await readHead(); if (h === 'UNREADABLE') return { status: 'UNAVAILABLE' as const, code: 'HEAD_UNREADABLE' }; return await retentionOf(h); } catch { return { status: 'UNAVAILABLE' as const, code: 'STORAGE_ERROR' }; } },
    async reconcile(tenantId) {
      const r = { appended: 0, cleared: 0, trimmed: 0, pending: 0, failed: 0 };
      const keys: string[] = []; try { const pg = await p.kv.list(AUDIT_PENDING_PREFIX, null, AUDIT_RECONCILE_BATCH); keys.push(...pg.keys); } catch { r.failed++; return r; }
      for (const key of keys) {
        try {
          const c = await p.store.get(key); if (c === null) continue;
          const it = parsePending(c.value); const eventId = key.slice(AUDIT_PENDING_PREFIX.length);
          if (it === null) { r.failed++; continue; }
          if ((await p.store.get(auditMarkerKey(eventId))) !== null) { await p.kv.delete(key); r.cleared++; continue; }
          if (!it.done && p.nowMs() - (parseUtcIso(it.intentAtUtc) as number) < AUDIT_PENDING_GRACE_MS) { r.pending++; continue; }   // the owning invocation may still be running
          const res = await append({ tenantId, class: 'MANDATORY', kind: it.kind, outcome: it.done ?? 'INTERRUPTED', subjectRef: it.subjectRef, operationId: it.operationId, reasonCode: it.done ? 'RECONCILED_FROM_OUTBOX' : 'COMPLETION_UNKNOWN', occurredAtUtc: it.intentAtUtc,
            attribution: it.actorRef ? ({ kind: 'PSEUDONYM', ref: it.actorRef } as never) : null });
          if (res.status === 'APPENDED' || res.status === 'REPLAY') { await p.kv.delete(key); if (res.status === 'APPENDED') r.appended++; else r.cleared++; } else { r.failed++; r.pending++; }
        } catch { r.failed++; }
      }
      // bounded retention (cap AND age): trim the oldest events; the head (truncation flag, new base) and the dropped-event counters are committed FIRST in ONE transaction, the deletions follow and are idempotent.
      // Up to AUDIT_TRIM_ROUNDS rounds per run, so a customer-lowered limit takes effect within one maintenance run for realistic volumes. The age limit is trimAgeDays(ttl), always before the platform expiry.
      try {
        let cfg: AuditRetentionSettings | null = null;
        for (let round = 0; round < AUDIT_TRIM_ROUNDS; round++) {
          const h = await readHead();
          if (h === 'UNREADABLE' || h.version === null || h.head.count === 0) break;
          // IDLE COST: the setting is read only when a trim is POSSIBLE under some valid setting (more events than the smallest cap, or an oldest event older than the shortest age limit); otherwise nothing is read beyond the head.
          if (p.maxRecords === undefined && h.head.count <= AUDIT_CAP_MIN && Date.parse(h.head.firstAtUtc) >= p.nowMs() - trimAgeDays(AUDIT_TTL_MIN_DAYS) * DAY_MS) break;
          cfg = cfg ?? await settings(); const { ttlDays, cap: capNow } = cfg;
          const cutoff = p.nowMs() - trimAgeDays(ttlDays) * DAY_MS;
          const overCap = Math.max(0, h.head.count - capNow);
          const aged = Date.parse(h.head.firstAtUtc) < cutoff;   // the oldest retained event is past the age limit (no read needed: the head carries its instant)
          if (overCap === 0 && !aged) break;
          const doomed = [] as NonNullable<Awaited<ReturnType<typeof readEntry>>>[]; let byAge = 0;
          const limit = Math.min(AUDIT_TRIM_BATCH, Math.max(0, h.head.count - 1));   // never trim the last retained event: the head keeps an anchored successor
          for (let sq = h.head.firstSeq; sq < h.head.firstSeq + limit; sq++) {
            const e = await readEntry(sq); if (!e) { r.failed++; return r; }
            const old = Date.parse(e.occurredAtUtc) < cutoff;
            if (!old && doomed.length >= overCap) break;
            doomed.push(e); if (old) byAge++;
          }
          if (doomed.length === 0) break;
          const n = doomed.length;
          const nextFirst = await readEntry(h.head.firstSeq + n); if (!nextFirst) { r.failed++; return r; }
          const next: AuditHead = { ...h.head, firstSeq: h.head.firstSeq + n, baseHash: doomed[doomed.length - 1].entryHash, firstAtUtc: nextFirst.occurredAtUtc, truncated: true, count: h.head.count - n };
          const sc = await p.store.get(auditStatsKey()); const cur = parseRetentionStats(sc ? sc.value : null);
          const stats = { droppedByCap: cur.droppedByCap + (n - byAge), droppedByAge: cur.droppedByAge + byAge, lastTrimAtUtc: new Date(p.nowMs()).toISOString() };
          const t = await p.store.transact([{ key: auditHeadKey(), expectVersion: h.version, value: JSON.stringify(next) }, { key: auditStatsKey(), expectVersion: sc ? sc.version : null, value: JSON.stringify(stats) }]);
          if (t.status !== 'COMMITTED') break;
          for (const e of doomed) { await p.kv.delete(auditEventKey(e.seq)); await p.kv.delete(auditMarkerKey(e.eventId)); await p.kv.delete(auditLinkKey(e.eventId)); }
          r.trimmed += n;
        }
      } catch { r.failed++; }
      r.pending = Math.max(r.pending, 0);
      return r;
    },
    async countAttribution(ref) {
      const out = { links: 0, pending: 0, unreadable: 0 };
      await listAll(AUDIT_LINK_PREFIX, async (k) => { const c = await p.store.get(k); if (!c) return; let o: unknown = null; try { o = JSON.parse(c.value); } catch { out.unreadable++; return; } const l = parseAttributionCell(o); if (!l) { out.unreadable++; return; } if (!isTombstone(l) && (ref === null || l.actorRef === ref)) out.links++; });
      await listAll(AUDIT_PENDING_PREFIX, async (k) => { const c = await p.store.get(k); const it = c ? parsePending(c.value) : null; if (c && !it) { out.unreadable++; return; } if (it && it.actorRef !== null && (ref === null || it.actorRef === ref)) out.pending++; });
      return out;
    },
    async attributionPopulation() {
      const byRef = new Map<string, number>(); let unreadable = 0;
      const bump = (r: string) => byRef.set(r, (byRef.get(r) ?? 0) + 1);
      const c1 = await listAll(AUDIT_LINK_PREFIX, async (k) => { const c = await p.store.get(k); if (!c) return; let o: unknown = null; try { o = JSON.parse(c.value); } catch { unreadable++; return; } const l = parseAttributionCell(o); if (!l) { unreadable++; return; } if (!isTombstone(l)) bump(l.actorRef); });
      const c2 = await listAll(AUDIT_PENDING_PREFIX, async (k) => { const c = await p.store.get(k); const it = c ? parsePending(c.value) : null; if (c && !it) { unreadable++; return; } if (it && it.actorRef !== null) bump(it.actorRef); });
      return { byRef, unreadable, complete: c1 && c2 && unreadable === 0 };
    },
    async scrubAttribution(tenantId, ref, operationId) {
      const out = { links: 0, pending: 0, conflicts: 0 }; let unreadable = 0;
      await listAll(AUDIT_LINK_PREFIX, async (k) => {
        for (let a = 0; a < ATTEMPTS; a++) {
          const c = await p.store.get(k); if (!c) return; let o: unknown = null; try { o = JSON.parse(c.value); } catch { unreadable++; return; }
          const l = parseAttributionCell(o); if (!l || isTombstone(l) || (ref !== null && l.actorRef !== ref)) return;
          const t = await p.store.transact([{ key: k, expectVersion: c.version, value: JSON.stringify({ eventId: l.eventId, erased: true }) }]);
          if (t.status === 'COMMITTED') { out.links++; return; } if (a === ATTEMPTS - 1) out.conflicts++;
        }
      });
      await listAll(AUDIT_PENDING_PREFIX, async (k) => {
        for (let a = 0; a < ATTEMPTS; a++) {
          const c = await p.store.get(k); if (!c) return; const it = parsePending(c.value); if (!it || it.actorRef === null || (ref !== null && it.actorRef !== ref)) return;
          const t = await p.store.transact([{ key: k, expectVersion: c.version, value: JSON.stringify({ ...it, actorRef: null }) }]);
          if (t.status === 'COMMITTED') { out.pending++; return; } if (a === ATTEMPTS - 1) out.conflicts++;
        }
      });
      if (out.links + out.pending > 0) await append({ tenantId, class: 'MANDATORY', kind: 'AUDIT_ATTRIBUTION_ERASED', outcome: 'ALLOWED', subjectRef: null, operationId, reasonCode: ref === null ? 'ALL' : 'ONE', occurredAtUtc: new Date(p.nowMs()).toISOString() });
      return unreadable > 0 ? { ...out, unreadable } : out;   // a link cell that cannot be parsed could not be erased: reported, never silently skipped
    },
  };
}
