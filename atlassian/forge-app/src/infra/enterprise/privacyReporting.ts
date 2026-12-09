/**
 * Atlassian personal-data reporting (Report accounts API) as PURE logic and PORTS (infra, not domain: the domain family carries no account-id word, actorRef.test.ts). DEFAULT OFF: nothing here is wired to the network. Calling the API from a Forge app needs the manifest scope
 * `report:personal-data` (and possibly the privacy helper's egress to api.atlassian.com: UNVERIFIED); neither is added by this change (owner approval, docs/enterprise/PRIVACY_REPORTING_DESIGN.md).
 *
 * What the platform requires (official docs, 2026-12-08): report every accountId whose personal data the app stores, at most every cycle period (default 7 days, the `Cycle-Period` header may change it),
 * up to 90 accounts per request (`@forge/api` `privacy.reportPersonalData` batches itself), never report `unknown`; `closed` => erase the account's personal data; `updated` => erase or refresh.
 * THIS APP STORES NO ACCOUNT ID (only a per-install keyed pseudonym), so the register of reportable accounts does not exist today. The ports below describe it; enabling it means storing account ids
 * (a new personal-data row) and is an owner decision. The mapping accountId -> pseudonym is recomputed server-side from the install secret (ActorService.deriveForErasure); no account id is kept after mapping.
 */
export const DEFAULT_CYCLE_MS = 7 * 86_400_000;
export const MAX_ACCOUNTS_PER_REQUEST = 90;
export interface ReportableAccount { readonly accountId: string; /** RFC 3339: when the app's data for this account was retrieved. */ readonly updatedAt: string }
export interface ReportedAccount { readonly accountId: string; readonly status: 'closed' | 'updated' }
/** Port over `privacy.reportPersonalData` (or the 3LO endpoint). `UNAVAILABLE` covers 4xx/5xx/429 (the caller keeps its register and retries after the cycle / Retry-After). */
export interface PrivacyReportPort { report(accounts: readonly ReportableAccount[]): Promise<{ status: 'OK'; accounts: readonly ReportedAccount[]; cyclePeriodMs?: number } | { status: 'UNAVAILABLE'; retryAfterMs?: number }> }
/** Register of the accounts the app reports (NOT BUILT: the app stores no account ids today). Resumable by cursor; `lastReportedAtMs` enforces the cycle period per account. */
export interface AccountRegister {
  page(cursor: string | null, limit: number): Promise<{ entries: ReadonlyArray<ReportableAccount & { lastReportedAtMs: number | null }>; nextCursor: string | null }>;
  markReported(accountIds: readonly string[], atMs: number): Promise<void>;
  /** Removes the account (after its erasure is verified, or on `closed`). */
  remove(accountId: string): Promise<void>;
}
const ACCOUNT_ID = /^[A-Za-z0-9:_.-]{1,128}$/;
export const reportable = (id: string): boolean => typeof id === 'string' && id !== 'unknown' && ACCOUNT_ID.test(id);

/** Entries due for a report: never reported, or reported at least one cycle ago; `unknown` and malformed ids are never reported; at most 90. */
export function dueForReport<T extends ReportableAccount & { lastReportedAtMs: number | null }>(entries: readonly T[], nowMs: number, cycleMs: number = DEFAULT_CYCLE_MS): T[] {
  return entries.filter((e) => reportable(e.accountId) && (e.lastReportedAtMs === null || nowMs - e.lastReportedAtMs >= cycleMs)).slice(0, MAX_ACCOUNTS_PER_REQUEST);
}
/** Parses a `Cycle-Period` value in seconds; anything else is the default (the app must follow a valid header value). */
export function cycleMsFromHeader(v: unknown): number { const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN; return Number.isFinite(n) && n > 0 && n <= 366 * 86_400 ? Math.floor(n * 1000) : DEFAULT_CYCLE_MS; }
/** The closed account ids of a response, restricted to the ids that were reported (a response naming another account is ignored). */
export function closedAccounts(sent: readonly ReportableAccount[], got: readonly ReportedAccount[]): string[] {
  const asked = new Set(sent.map((s) => s.accountId));
  return [...new Set(got.filter((g) => g.status === 'closed' && asked.has(g.accountId)).map((g) => g.accountId))];
}

/**
 * R76 PRIV3 / PRIV4: adapter from the Forge privacy helper (`privacy.reportPersonalData`, injected: this file imports nothing from Forge) to the PrivacyReportPort.
 *
 *  Shipped default OFF: `PRIVACY_REPORTING_ENABLED` is the build default; the candidate runtime enables it only with the Forge environment variable ENTERPRISE_PRIVACY_REPORTING=ON (`privacyReportingEnabled`), and
 *  only a build whose manifest declares `report:personal-data` can succeed (the platform refuses the call otherwise: that is UNAVAILABLE, never success).
 *  VERIFIED in the installed @forge/api source (8.5.1): 200 -> accounts, 204 -> [], every other status REJECTS with the Response, so `status` and the `Retry-After` header are readable from the rejection; the
 *  `Cycle-Period` header is NOT exposed (the 7-day default applies; a faster platform cycle is UNVERIFIED). Rules: ids `unknown` / malformed are never sent; at most 90 per call (the helper batches more itself);
 *  any rejection or throw is UNAVAILABLE with a bounded `retryAfterMs` taken ONLY from a numeric Retry-After of a 429 / 503 (anything else: the caller's default back-off); a malformed answer row is dropped; no
 *  account id, response body or message is ever copied into the result, an error or a log.
 */
export const PRIVACY_REPORTING_ENABLED = false as const;
export const PRIVACY_REPORTING_FLAG_NAME = 'ENTERPRISE_PRIVACY_REPORTING';
/** Default OFF: anything but the exact value ON is OFF. */
export const privacyReportingEnabled = (env: Readonly<Record<string, string | undefined>> | undefined): boolean => env !== undefined && env !== null && typeof env === 'object' && env[PRIVACY_REPORTING_FLAG_NAME] === 'ON';
export const MAX_RETRY_AFTER_MS = 24 * 3_600_000;
export const DEFAULT_BACKOFF_MS = 3_600_000;
export type PrivacyHelper = (accounts: Array<{ accountId: string; updatedAt: string }>) => Promise<ReadonlyArray<{ accountId?: unknown; status?: unknown }>>;
/** Seconds from a Retry-After header value (integer seconds only; an HTTP date is not honoured), bounded to 24 h; null when absent or invalid. */
export function retryAfterMsFromHeader(v: unknown): number | null {
  const n = typeof v === 'string' && /^\d{1,7}$/.test(v.trim()) ? Number(v.trim()) : typeof v === 'number' && Number.isInteger(v) ? v : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.min(n * 1000, MAX_RETRY_AFTER_MS) : null;
}
const rejectionRetryAfter = (e: unknown): number | undefined => {
  const r = e as { status?: unknown; headers?: { get?: (n: string) => unknown } } | null;
  if (r === null || typeof r !== 'object' || (r.status !== 429 && r.status !== 503)) return undefined;
  let h: unknown; try { h = typeof r.headers?.get === 'function' ? r.headers.get('retry-after') : undefined; } catch { h = undefined; }
  return retryAfterMsFromHeader(h) ?? undefined;
};
export function createPrivacyHelperPort(helper: PrivacyHelper): PrivacyReportPort {
  return {
    async report(accounts) {
      const send = accounts.filter((a) => reportable(a.accountId)).slice(0, MAX_ACCOUNTS_PER_REQUEST).map((a) => ({ accountId: a.accountId, updatedAt: a.updatedAt }));
      if (send.length === 0) return { status: 'OK', accounts: [] };
      try {
        const res = await helper(send); const out: ReportedAccount[] = []; const asked = new Set(send.map((x) => x.accountId));
        for (const r of Array.isArray(res) ? res : []) if (typeof r.accountId === 'string' && asked.has(r.accountId) && (r.status === 'closed' || r.status === 'updated')) out.push({ accountId: r.accountId, status: r.status });
        return { status: 'OK', accounts: out };
      } catch (e) { const ra = rejectionRetryAfter(e); return ra === undefined ? { status: 'UNAVAILABLE' } : { status: 'UNAVAILABLE', retryAfterMs: ra }; }
    },
  };
}
