/**
 * The ONE place that sorts the schema number stored in a settings, control or job record into its class. The class decides the answer:
 *   CURRENT          this version's own number: the record is checked in full (an unknown or missing field is a damaged record).
 *   OLDER_SUPPORTED  a whole number below this version's for which a documented reader exists (OLDER_READERS). The list is EMPTY today: the first release is the first shape, so there is nothing older to read and no migration framework.
 *   NEWER            a whole number above this version's: written by a newer version. Lasting, not an outage. Answer: update the app.
 *   INVALID          a number is present but not usable (0, negative, fractional, text, null, true, an older number without a reader). Never called newer as a fact. Answer: one answer for all: the number is not valid, a newer version may have written it or the record is damaged; update the app, and if that does not help contact support; do not delete data.
 *   NONE             no number at all: a damaged record, contact support.
 * A storage read that FAILS (timeout, rate limit, service error) never reaches this function: it is temporary and retryable. A record that was read and does not validate is never temporary.
 */
export const CURRENT_STORED_VERSION = 1;
/** Documented readers for older numbers: number -> reader. Empty on purpose. Adding an entry is the only way a lower number becomes readable. */
export const OLDER_READERS: Readonly<Record<number, (record: unknown) => unknown>> = Object.freeze({});
export type StoredVersionClass = 'CURRENT' | 'OLDER_SUPPORTED' | 'NEWER' | 'INVALID' | 'NONE';
/** From the STORED VALUE only. NONE = there is no number at all (the record is then damaged: no advice to update). INVALID = a number is present but is not a usable one; it is never called newer as a fact. */
export function classifyStoredVersion(v: unknown, opts?: { readonly readers?: Readonly<Record<number, unknown>> }): StoredVersionClass {
  if (v === undefined) return 'NONE';
  if (typeof v === 'number' && Number.isSafeInteger(v)) {
    if (v === CURRENT_STORED_VERSION) return 'CURRENT';
    if (v > CURRENT_STORED_VERSION) return 'NEWER';
    return Object.prototype.hasOwnProperty.call(opts?.readers ?? OLDER_READERS, v) ? 'OLDER_SUPPORTED' : 'INVALID';
  }
  return 'INVALID';
}
/** The error a validator reports for a record whose number is present but INVALID (one code, no content). A NEWER number keeps the errors the schema check already gives. */
export const VERSION_INVALID_ERROR = 'SCHEMA_VERSION_INVALID';
export const versionOf = (input: unknown): unknown => (input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>).schemaVersion : undefined);
