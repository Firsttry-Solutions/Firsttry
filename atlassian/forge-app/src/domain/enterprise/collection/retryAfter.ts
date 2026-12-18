/**
 * Retry-After parsing (RFC 9110 section 10.2.3): a non-negative integer number of seconds OR an HTTP-date. Anything else is MALFORMED, never guessed.
 *
 * Why not `Number(header)` (the existing `retryAfterSeconds` in coverage.ts): `Number('')` is 0, `Number('0x10')` is 16, `Number('1e3')` is 1000 and
 * `Number(' 12 ')` is 12, so an empty, hexadecimal, exponent or padded header would silently become a delay. This parser accepts ONLY digits or a real date;
 * a malformed header is reported as such so the caller can apply its documented default backoff instead of trusting a wrong number.
 * The raw header value is never echoed (it comes from the network).
 */
import { COLLECTION_POLICY } from './policy';

export type RetryAfter =
  | { readonly kind: 'SECONDS'; readonly seconds: number }
  | { readonly kind: 'ABSENT' }
  | { readonly kind: 'MALFORMED' };

const DIGITS = /^\d{1,9}$/;
const IMF = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
const RFC850 = /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-(\d{2}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
const ASCTIME = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ( \d|\d{2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function httpDateMs(s: string): number | null {
  let y: number, mo: number, d: number, h: number, mi: number, se: number;
  let m = IMF.exec(s);
  if (m) { d = +m[2]; mo = MONTHS.indexOf(m[3]); y = +m[4]; h = +m[5]; mi = +m[6]; se = +m[7]; }
  else if ((m = RFC850.exec(s))) { d = +m[2]; mo = MONTHS.indexOf(m[3]); y = 1900 + +m[4]; if (y < 1970) y += 100; h = +m[5]; mi = +m[6]; se = +m[7]; }
  else if ((m = ASCTIME.exec(s))) { mo = MONTHS.indexOf(m[2]); d = +m[3].trim(); h = +m[4]; mi = +m[5]; se = +m[6]; y = +m[7]; }
  else return null;
  if (h > 23 || mi > 59 || se > 60 || d < 1 || d > 31) return null;
  const t = Date.UTC(y, mo, d, h, mi, se);
  const back = new Date(t);
  // Reject calendar overflow (31 Feb): the fields must survive the round trip.
  if (!Number.isFinite(t) || back.getUTCFullYear() !== y || back.getUTCMonth() !== mo || back.getUTCDate() !== d) return null;
  return t;
}

export function parseRetryAfter(raw: unknown, nowMs: number): RetryAfter {
  if (raw === null || raw === undefined) return { kind: 'ABSENT' };
  if (typeof raw !== 'string') return { kind: 'MALFORMED' };
  const s = raw.trim();
  if (s === '') return { kind: 'MALFORMED' };
  const cap = COLLECTION_POLICY.retryAfterCapSeconds;
  if (DIGITS.test(s)) return { kind: 'SECONDS', seconds: Math.min(cap, Number(s)) };
  const t = httpDateMs(s);
  if (t === null) return { kind: 'MALFORMED' };
  return { kind: 'SECONDS', seconds: Math.min(cap, Math.max(0, Math.ceil((t - nowMs) / 1000))) };
}
