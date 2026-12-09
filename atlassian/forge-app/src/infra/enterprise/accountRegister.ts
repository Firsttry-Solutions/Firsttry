/**
 * Account register for the Atlassian personal-data reporting API (R76 PRIV4, CANDIDATE branch feature/priv4-manifest-r76h, DEFAULT OFF). No Forge import.
 *
 *  WHY IT EXISTS. The app stores no accountId (PERSONAL_DATA_INVENTORY_R76.md), only per-installation keyed pseudonyms of the people for whom identity persistence is ON. The reporting API takes accountIds, so reporting
 *  a pseudonym-holding person needs the accountId. This register is the ONE new accountId store and holds the minimum the guidelines require: `{accountId, updatedAt}` (+ the last report time, to honour the cycle).
 *  No name, e-mail, avatar, group or role is kept. An account is registered only when a stable pseudonym is about to be persisted for it (`register` before every persisting derivation) and is removed on `closed`,
 *  on administrator erasure of that person (the pseudonym is re-derived server-side from the register's accountId to find the match), and by delete-all (control record family). If registration fails the
 *  persisting action is REFUSED: a pseudonym is never persisted for an account the platform could not be told about.
 *
 *  Storage: control record `ft:gov:v1:ectl:acctreg` of the `ftjob` Custom Entity, written ONLY by compare-and-set on `seq` (same pattern as the consent and retention records). Bounded: REGISTER_MAX entries; beyond it
 *  `register` returns FULL (fail closed, visible), never a silent drop. The value is the personal data: it is never logged, put in an error, an audit event, a receipt or a response.
 */
import { controlRecordKey } from '../../domain/enterprise/storageKeys';
import { entityKeyOf, type EntityStore, type FtjobValue } from './entityStore';
import { reportable, type AccountRegister } from './privacyReporting';
import type { ActorService } from './actors';

export const REGISTER_VERSION = 1 as const;
export const REGISTER_MAX = 1000;
export interface RegisterEntry { readonly accountId: string; /** ms: when the app last obtained data for this account (first registration; refreshed on an `updated` report). */ readonly updatedAtMs: number; readonly lastReportedAtMs: number | null }
/** `retryNotBeforeMs`: no report is attempted before this instant (set from a 429 / 503 Retry-After, or the default back-off after an unavailable platform); 0 = none. */
export interface RegisterRecord { readonly v: typeof REGISTER_VERSION; readonly seq: number; readonly retryNotBeforeMs: number; readonly entries: readonly RegisterEntry[] }
export const EMPTY_REGISTER: RegisterRecord = Object.freeze({ v: REGISTER_VERSION, seq: 0, retryNotBeforeMs: 0, entries: Object.freeze([]) as readonly RegisterEntry[] });

export function validateRegisterRecord(v: unknown): { ok: true; value: RegisterRecord } | { ok: false; error: string } {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: 'NOT_AN_OBJECT' };
  const r = v as { v?: unknown; seq?: unknown; entries?: unknown; retryNotBeforeMs?: unknown };
  if (Object.keys(r).sort().join(',') !== 'entries,retryNotBeforeMs,seq,v' || r.v !== REGISTER_VERSION || !Number.isInteger(r.seq) || (r.seq as number) < 0 || !Number.isFinite(r.retryNotBeforeMs) || (r.retryNotBeforeMs as number) < 0 || !Array.isArray(r.entries) || r.entries.length > REGISTER_MAX) return { ok: false, error: 'SHAPE' };
  const seen = new Set<string>();
  for (const e of r.entries as unknown[]) {
    const o = e as { accountId?: unknown; updatedAtMs?: unknown; lastReportedAtMs?: unknown };
    if (o === null || typeof o !== 'object' || Object.keys(o).sort().join(',') !== 'accountId,lastReportedAtMs,updatedAtMs' || typeof o.accountId !== 'string' || !reportable(o.accountId) || seen.has(o.accountId)
      || !Number.isFinite(o.updatedAtMs) || (o.updatedAtMs as number) < 0 || (o.lastReportedAtMs !== null && (!Number.isFinite(o.lastReportedAtMs) || (o.lastReportedAtMs as number) < 0))) return { ok: false, error: 'ENTRY' };
    seen.add(o.accountId);
  }
  return { ok: true, value: v as RegisterRecord };
}

export interface AccountRegisterStore {
  /** The current record (EMPTY_REGISTER when none). Throws when the stored value is corrupt: callers treat a throw as UNAVAILABLE (never "nothing registered"). */
  read(): Promise<RegisterRecord>;
  compareAndSet(expectedSeq: number, next: RegisterRecord): Promise<{ ok: true } | { ok: false; current: RegisterRecord }>;
}

export function createEntityAccountRegisterStore(entities: EntityStore): AccountRegisterStore {
  const route = entityKeyOf(controlRecordKey('acctreg'));
  if (!route) throw new Error('ACCOUNT_REGISTER_ROUTE_MISSING');
  const key = route.entityKey;
  const row = (r: RegisterRecord): FtjobValue => ({ role: 'CONTROL', phase: 'CONTROL', state: 'NONE', contextKind: 'NONE', seq: r.seq, createdAt: 0, updatedAt: 0, leaseExpiresAt: 0, resumeAfter: 0, record: r });
  const parse = (v: FtjobValue | undefined | null): RegisterRecord => {
    if (v === undefined || v === null) return EMPTY_REGISTER;
    const ok = validateRegisterRecord(v.record);
    if (!ok.ok || ok.value.seq !== v.seq) throw new Error(`STORED_ACCOUNT_REGISTER_CORRUPT:${ok.ok ? 'SEQ_MISMATCH' : (ok as { error: string }).error}`);   // fixed codes only: never the value
    return ok.value;
  };
  return {
    async read() { return parse(await entities.get(key)); },
    async compareAndSet(expectedSeq, next) {
      const v = validateRegisterRecord(next);
      if (!v.ok || next.seq !== expectedSeq + 1) throw new Error('ACCOUNT_REGISTER_RECORD_REJECTED');
      if (expectedSeq === 0) {
        const r = await entities.createIfAbsent(key, row(next));
        return r.created ? { ok: true } : { ok: false, current: parse((r as { existing: FtjobValue }).existing) };
      }
      const r = await entities.compareAndSet(key, expectedSeq, row(next));
      return r.ok ? { ok: true } : { ok: false, current: parse((r as { current: FtjobValue | null }).current) };
    },
  };
}

export function createInMemoryAccountRegisterStore(initial: RegisterRecord = EMPTY_REGISTER): AccountRegisterStore & { snapshot(): RegisterRecord; corrupt(): void; failNextWrites(n: number): void } {
  let rec: RegisterRecord | 'CORRUPT' = initial; let fail = 0;
  return {
    snapshot: () => (rec === 'CORRUPT' ? EMPTY_REGISTER : rec), corrupt: () => { rec = 'CORRUPT'; }, failNextWrites: (n) => { fail = n; },
    async read() { if (rec === 'CORRUPT') throw new Error('STORED_ACCOUNT_REGISTER_CORRUPT'); return rec; },
    async compareAndSet(expectedSeq, next) {
      const v = validateRegisterRecord(next);
      if (!v.ok || next.seq !== expectedSeq + 1) throw new Error('ACCOUNT_REGISTER_RECORD_REJECTED');
      if (fail > 0) { fail--; throw new Error('STORE_UNAVAILABLE'); }
      if (rec === 'CORRUPT') throw new Error('STORED_ACCOUNT_REGISTER_CORRUPT');
      if (rec.seq !== expectedSeq) return { ok: false, current: rec };
      rec = next; return { ok: true };
    },
  };
}

export type RegisterOutcome = 'OK' | 'UNAVAILABLE' | 'FULL' | 'INVALID';
export interface AccountRegisterService extends AccountRegister {
  /** Registers `accountId` before a stable pseudonym is persisted for it. Idempotent; a write happens only when the account is new. */
  register(accountId: unknown): Promise<RegisterOutcome>;
  /** `updated` report with nothing to refresh: records that the app holds no newer data (updatedAt = now) so the same `updated` is not repeated. */
  markUpdated(accountIds: readonly string[], atMs: number): Promise<void>;
  /** Removes every account whose server-derived pseudonym equals `ref` (null = every account). Returns the number removed, or null when the register could not be read or written (never "none"). */
  eraseMatching(ref: string | null, pseudonymOf: (accountId: string) => Promise<string | null>): Promise<number | null>;
  size(): Promise<number | null>;
  /** Persisted back-off (a restart or another invocation honours it). `get` throws when the register is unreadable. */
  retryNotBefore(): Promise<number>;
  setRetryNotBefore(ms: number): Promise<void>;
}

export function createAccountRegisterService(store: AccountRegisterStore, clock: { nowMs(): number }): AccountRegisterService {
  const update = async (fn: (cur: RegisterRecord) => { entries?: RegisterEntry[]; retryNotBeforeMs?: number } | null): Promise<'OK' | 'UNAVAILABLE' | 'FULL'> => {
    for (let attempt = 0; attempt < 4; attempt++) {
      let cur: RegisterRecord; try { cur = await store.read(); } catch { return 'UNAVAILABLE'; }
      const patch = fn(cur); if (patch === null) return 'OK';
      const entries = patch.entries ?? [...cur.entries];
      if (entries.length > REGISTER_MAX) return 'FULL';
      let res; try { res = await store.compareAndSet(cur.seq, { v: REGISTER_VERSION, seq: cur.seq + 1, retryNotBeforeMs: patch.retryNotBeforeMs ?? cur.retryNotBeforeMs, entries }); } catch { return 'UNAVAILABLE'; }
      if (res.ok) return 'OK';
    }
    return 'UNAVAILABLE';   // lost the race four times: retryable, never a silent success
  };
  const sorted = (xs: readonly RegisterEntry[]): RegisterEntry[] => [...xs].sort((a, b) => (a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0));
  return {
    async register(accountId) {
      if (typeof accountId !== 'string' || !reportable(accountId)) return 'INVALID';
      return update((cur) => (cur.entries.some((e) => e.accountId === accountId) ? null : { entries: sorted([...cur.entries, { accountId, updatedAtMs: clock.nowMs(), lastReportedAtMs: null }]) }));
    },
    async page(cursor, limit) {
      const cur = await store.read();   // a throw propagates: the step reports UNAVAILABLE and keeps the register
      const start = cursor === null ? 0 : Number(cursor); const from = Number.isInteger(start) && start >= 0 ? start : 0; const n = Math.max(1, Math.min(limit, 90));
      const slice = cur.entries.slice(from, from + n);
      return { entries: slice.map((e) => ({ accountId: e.accountId, updatedAt: new Date(e.updatedAtMs).toISOString(), lastReportedAtMs: e.lastReportedAtMs })), nextCursor: from + n < cur.entries.length ? String(from + n) : null };
    },
    async markReported(accountIds, atMs) {
      const ids = new Set(accountIds); const r = await update((cur) => cur.entries.some((e) => ids.has(e.accountId)) ? { entries: cur.entries.map((e) => (ids.has(e.accountId) ? { ...e, lastReportedAtMs: atMs } : e)) } : null);
      if (r !== 'OK') throw new Error('REGISTER_WRITE_FAILED');
    },
    async markUpdated(accountIds, atMs) {
      const ids = new Set(accountIds); const r = await update((cur) => cur.entries.some((e) => ids.has(e.accountId)) ? { entries: cur.entries.map((e) => (ids.has(e.accountId) ? { ...e, updatedAtMs: atMs, lastReportedAtMs: atMs } : e)) } : null);
      if (r !== 'OK') throw new Error('REGISTER_WRITE_FAILED');
    },
    async remove(accountId) {
      const r = await update((cur) => cur.entries.some((e) => e.accountId === accountId) ? { entries: cur.entries.filter((e) => e.accountId !== accountId) } : null);
      if (r !== 'OK') throw new Error('REGISTER_WRITE_FAILED');
    },
    async eraseMatching(ref, pseudonymOf) {
      let cur: RegisterRecord; try { cur = await store.read(); } catch { return null; }
      const drop = new Set<string>();
      for (const e of cur.entries) { if (ref === null) { drop.add(e.accountId); continue; } let p: string | null = null; try { p = await pseudonymOf(e.accountId); } catch { return null; } if (p === null) return null; if (p === ref) drop.add(e.accountId); }
      if (drop.size === 0) return 0;
      const r = await update((c) => c.entries.some((e) => drop.has(e.accountId)) ? { entries: c.entries.filter((e) => !drop.has(e.accountId)) } : null);
      return r === 'OK' ? drop.size : null;
    },
    async retryNotBefore() { return (await store.read()).retryNotBeforeMs; },
    async setRetryNotBefore(ms) { const r = await update((cur) => (cur.retryNotBeforeMs === ms ? null : { retryNotBeforeMs: ms })); if (r !== 'OK') throw new Error('REGISTER_WRITE_FAILED'); },
    async size() { try { return (await store.read()).entries.length; } catch { return null; } },
  };
}

/** Adds `register` to an ActorService (the ONLY change: derivation, resolution and erasure behave exactly as before). Used only when privacy reporting is ON. */
export function withAccountRegister(actors: ActorService, service: Pick<AccountRegisterService, 'register'>): ActorService {
  return Object.freeze({ ...actors, register: (accountId: unknown) => service.register(accountId) });
}
/** The refusal every persisting call site returns when registration did not succeed: nothing was written for that person. */
export const REGISTER_REFUSAL_CODE = 'IDENTITY_REGISTER_UNAVAILABLE' as const;
/** Convenience for call sites: true when the account may be persisted (reporting OFF, or registered). */
export async function registeredOrOff(actors: { register?(accountId: unknown): Promise<'OK' | 'UNAVAILABLE' | 'FULL' | 'INVALID'> }, accountId: unknown): Promise<boolean> {
  if (typeof actors.register !== 'function') return true;
  try { return (await actors.register(accountId)) === 'OK'; } catch { return false; }
}
