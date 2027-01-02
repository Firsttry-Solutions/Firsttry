/**
 * The ONE place that sorts the schema number stored in a settings, control or job record into its class. The class decides the answer:
 *   CURRENT          this version's own number: the record is checked in full (an unknown or missing field is a damaged record).
 *   OLDER_SUPPORTED  a whole number below this version's for which a documented reader exists (OLDER_READERS). The list is EMPTY today: the first release is the first shape, so there is nothing older to read and no migration framework.
 *   NEWER            a whole number above this version's: written by a newer version. Lasting, not an outage. Answer: update the app.
 *   INVALID          everything else (a missing number, 0, a negative or fractional number, text, null, and an older number without a reader). Lasting. Answer: contact support, never "update the app".
 * A storage read that FAILS (timeout, rate limit, service error) never reaches this function: it is temporary and retryable. A record that was read and does not validate is never temporary.
 */
export const CURRENT_STORED_VERSION = 1;
/** Documented readers for older numbers: number -> reader. Empty on purpose. Adding an entry is the only way a lower number becomes readable. */
export const OLDER_READERS: Readonly<Record<number, (record: unknown) => unknown>> = Object.freeze({});
export type StoredVersionClass = 'CURRENT' | 'OLDER_SUPPORTED' | 'NEWER' | 'INVALID';
export function classifyStoredVersion(v: unknown, opts?: { readonly legacyNewerLooking?: boolean; readonly readers?: Readonly<Record<number, unknown>> }): StoredVersionClass {
  if (typeof v === 'number' && Number.isSafeInteger(v)) {
    if (v === CURRENT_STORED_VERSION) return 'CURRENT';
    if (v > CURRENT_STORED_VERSION) return 'NEWER';
    return Object.prototype.hasOwnProperty.call(opts?.readers ?? OLDER_READERS, v) ? 'OLDER_SUPPORTED' : 'INVALID';
  }
  // The settings record only: the R77-L4 negative controls pin a stored text number above this version's ("2") and null as "written by a newer version". Kept as found; every other record and every other value follows the four classes.
  if (opts?.legacyNewerLooking === true && (v === null || (typeof v === 'string' && /^[0-9]+$/.test(v) && Number(v) > CURRENT_STORED_VERSION))) return 'NEWER';
  return 'INVALID';
}
/** The error a validator reports for a record whose number is INVALID (one code, no content). A NEWER number keeps the errors the schema check already gives. */
export const VERSION_INVALID_ERROR = 'SCHEMA_VERSION_INVALID';
export const versionOf = (input: unknown): unknown => (input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>).schemaVersion : undefined);
