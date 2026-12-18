/**
 * Free-text discovery and erasure PLANNING (R76 PRIV3). No Forge import. Bounded, read-only, pattern-based.
 *
 *  DISCOVERY  walks the governance record families (DECISION, EXCEPTION, APPROVAL, REMEDIATION) and the template family with a persisted-by-caller cursor and at most `maxRecords` records per call. For every free-text
 *             field of domain/enterprise/freeText.ts it records ONLY the PATTERN flags (EMAIL, ACCOUNT_ID, MENTION, PSEUDONYM_REF, PHONE_LIKE, LONG_DIGITS). The text is never returned, logged or copied.
 *             The report states `reliability: PATTERN_MATCH_ONLY`: a field without a flag is NOT_FLAGGED, never "clean"; names and descriptions of people are not detectable. An unreadable record or an
 *             incomplete walk makes the report INCOMPLETE.
 *  PLANNING   maps every flagged field to the C6.1 state it is in TODAY and the next action. Free text inside a hashed governance record cannot be rewritten in place: the record is referenced by content hash by
 *             later records (an erasure is a certified transformation that cascades to every referrer, see docs/enterprise/ERASURE_SCOPE_AND_LIMITS_R76.md). This slice does NOT perform that cascade, so a flagged
 *             field is reported STILL_STORED with `ERASED` never claimed. R76 PRIV4: for the fields of freeTextRedaction.ts the plan now names the certified redaction (ft_privacyFreeText_v1) as the next action.
 */
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { KEY_FAMILIES } from '../../domain/enterprise/storageKeys';
import { personalDataPatterns, type PersonalDataPattern } from '../../domain/enterprise/freeText';
import { REDACTABLE_FIELDS } from '../../domain/enterprise/freeTextRedaction';
import { ACK_NOTE_PREFIX } from './ackNoteRedaction';
const REDACTABLE_FIELD_IDS: ReadonlySet<string> = new Set([...REDACTABLE_FIELDS.map((f) => f.fieldId), 'DRIFT_ACK_NOTE']);   // DRIFT_ACK_NOTE: redacted in place by redactAckNotes (same action)

export const DISCOVERY_FAMILIES = Object.freeze(['DECISION', 'EXCEPTION', 'APPROVAL', 'REMEDIATION', 'TEMPLATE', 'DRIFT_ACK'] as const);   // R77 A10: DRIFT_ACK = the stored-version entries `_drift-ack` (POLICY_VERSION family)
export type DiscoveryFamily = typeof DISCOVERY_FAMILIES[number];
export interface DiscoveryCursor { readonly familyIndex: number; readonly listCursor: string | null }
export const DISCOVERY_START: DiscoveryCursor = Object.freeze({ familyIndex: 0, listCursor: null });
export interface FlaggedField { readonly recordId: string; readonly fieldId: string; readonly patterns: readonly PersonalDataPattern[] }
export interface DiscoveryReport {
  readonly status: 'COMPLETE_FOR_PATTERNS' | 'INCOMPLETE';
  readonly reliability: 'PATTERN_MATCH_ONLY';
  readonly scannedRecords: number; readonly scannedFields: Readonly<Record<string, number>>; readonly flaggedFields: Readonly<Record<string, number>>;
  /** At most 50, ids and pattern names only. */
  readonly flagged: readonly FlaggedField[]; readonly unreadable: number;
  readonly cursor: DiscoveryCursor | null;
  readonly notScanned: readonly string[];
}
export interface DiscoveryPorts { readonly store: GovernanceStore; readonly kv: Pick<KvStore, 'list' | 'get'>; readonly maxRecords?: number }

type Extract1 = Array<{ fieldId: string; text: unknown }>;
function fieldsOf(family: DiscoveryFamily, rec: { payload?: Record<string, unknown> }): Extract1 {
  const p = rec.payload ?? {};
  switch (family) {
    case 'DECISION': return [{ fieldId: 'DECISION_JUSTIFICATION', text: p.justification }];
    case 'EXCEPTION': return [{ fieldId: 'EXCEPTION_JUSTIFICATION', text: p.justification }];
    case 'APPROVAL': return [{ fieldId: 'APPROVAL_REJECTION_REASON', text: p.reason }];
    case 'REMEDIATION': return p.payloadType === undefined ? [{ fieldId: 'REMEDIATION_OWNER_SLOT', text: p.ownerSlot }, { fieldId: 'REMEDIATION_INSTRUCTIONS_KEY', text: p.instructionsKey }] : [];
    case 'TEMPLATE': return [{ fieldId: 'CAMPAIGN_TEMPLATE_NAME', text: (p.template as { name?: unknown } | undefined)?.name }];
    case 'DRIFT_ACK': return [{ fieldId: 'DRIFT_ACK_NOTE', text: (rec as { note?: unknown }).note }];
  }
}
const parse = (v: unknown): { recordId?: string; payload?: Record<string, unknown> } | null => {
  try { const o = typeof v === 'string' ? JSON.parse(v) : v; return o && typeof o === 'object' && !Array.isArray(o) ? (o as never) : null; } catch { return null; }
};

/** ONE bounded call: resumes at `cursor`, returns the report of THIS call and the cursor to continue (null = every family walked). */
export async function scanFreeText(p: DiscoveryPorts, cursor: DiscoveryCursor = DISCOVERY_START): Promise<DiscoveryReport> {
  const budget = Math.max(1, Math.min(p.maxRecords ?? 200, 1000));
  const scannedFields: Record<string, number> = {}, flaggedFields: Record<string, number> = {}; const flagged: FlaggedField[] = [];
  let scanned = 0, unreadable = 0, fi = cursor.familyIndex, lc = cursor.listCursor;
  while (fi < DISCOVERY_FAMILIES.length && scanned < budget) {
    const family = DISCOVERY_FAMILIES[fi]; const prefix = family === 'DRIFT_ACK' ? ACK_NOTE_PREFIX : KEY_FAMILIES[family].prefix;
    const pg = await p.kv.list(prefix, lc, Math.max(1, Math.min(50, budget - scanned)));
    for (const key of pg.keys) {
      scanned++;
      const raw = family === 'TEMPLATE' || family === 'DRIFT_ACK' ? await p.kv.get(key) : (await p.store.get(key))?.value ?? (await p.kv.get(key));
      const rec = raw === undefined || raw === null ? null : parse(raw);
      if (family === 'DRIFT_ACK' && rec && typeof (rec as { seq?: unknown }).seq === 'number') (rec as { recordId?: string }).recordId = `ack#${(rec as { seq: number }).seq}`;
      if (!rec || typeof rec.recordId !== 'string') { unreadable++; continue; }
      for (const f of fieldsOf(family, rec)) {
        if (typeof f.text !== 'string') continue;
        scannedFields[f.fieldId] = (scannedFields[f.fieldId] ?? 0) + 1;
        const patterns = personalDataPatterns(f.text);
        if (patterns.length > 0) { flaggedFields[f.fieldId] = (flaggedFields[f.fieldId] ?? 0) + 1; if (flagged.length < 50) flagged.push({ recordId: rec.recordId, fieldId: f.fieldId, patterns }); }
      }
    }
    lc = pg.nextCursor; if (lc === null) { fi++; }
  }
  const done = fi >= DISCOVERY_FAMILIES.length;
  return { status: done && unreadable === 0 ? 'COMPLETE_FOR_PATTERNS' : 'INCOMPLETE', reliability: 'PATTERN_MATCH_ONLY', scannedRecords: scanned, scannedFields, flaggedFields, flagged, unreadable, cursor: done ? null : { familyIndex: fi, listCursor: lc },
    notScanned: ['Jira-derived names inside evidence snapshots', 'legacy access-review justifications and attestation notes', 'text that has no pattern (a person\'s name or a description of a person)'] };
}

export type FreeTextPlanState = 'STILL_STORED_FLAGGED' | 'REDACTION_AVAILABLE' | 'NOT_ASSESSED';
export interface FreeTextPlanRow { readonly fieldId: string; readonly count: number; readonly state: FreeTextPlanState; readonly erased: false; readonly nextAction: 'RETENTION_EXCEPTION_REVIEW_OR_INSTALLATION_DELETION' | 'REDACT_FLAGGED_TEXT' | 'RUN_DISCOVERY'; readonly text: string }
/** C6.1 honest state per flagged field class. `erased` is the literal false: this slice never performs (or claims) erasure of free text inside hashed records. */
export function planFreeTextErasure(r: DiscoveryReport): FreeTextPlanRow[] {
  // R76 PRIV4: the fields of REDACTABLE_FIELDS can be erased by the certified redaction (ft_privacyFreeText_v1, freeTextRedactionService). Until that action has run for the record they are STILL stored: the plan names the action, never claims it was done.
  const rows: FreeTextPlanRow[] = Object.entries(r.flaggedFields).map(([fieldId, count]) => REDACTABLE_FIELD_IDS.has(fieldId)
    ? { fieldId, count, state: 'REDACTION_AVAILABLE' as const, erased: false as const, nextAction: 'REDACT_FLAGGED_TEXT' as const,
        text: `${count} record(s) have a ${fieldId} field that looks like it may contain personal data (pattern match only). The text is still stored until you run the free-text redaction (scope FLAGGED, or ALL_TEXT to include text no pattern can detect).` }
    : { fieldId, count, state: 'STILL_STORED_FLAGGED' as const, erased: false as const, nextAction: 'RETENTION_EXCEPTION_REVIEW_OR_INSTALLATION_DELETION' as const,
        text: `${count} record(s) have a ${fieldId} field that looks like it may contain personal data (pattern match only). The text is still stored: this field is not covered by the redaction and is removed only with the record or the installation.` });
  if (r.status === 'INCOMPLETE') rows.push({ fieldId: 'ALL_FREE_TEXT', count: r.scannedRecords, state: 'NOT_ASSESSED', erased: false, nextAction: 'RUN_DISCOVERY', text: 'The scan is incomplete (more records remain or some were unreadable): free-text fields are NOT ASSESSED, not clean.' });
  return rows;
}
