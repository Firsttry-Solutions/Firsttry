/**
 * IDENTIFICATION FROM A STORED INVENTORY SNAPSHOT (R77 OPS-JOURNEY 2): the shipped build has the durable, paged, resumable, checkpointed inventory collector (ft_collectInventory_v1; read scopes only), so identification reads the
 * snapshot that collector stored instead of re-reading Jira with a size cap. PURE: no I/O, no clock. Complete-or-UNKNOWN: a snapshot whose field list is not COMPLETE (or whose chunks cannot be verified) yields NO candidate.
 * What a snapshot knows: per field the number of screens and contexts (not their ids) and the platform's last-use state. A field with no contexts cannot belong to a project, so projects are read as none then; anything
 * not known stays UNKNOWN. A field with tracked use inside the last year, or a locked field, is never a candidate. Identification only: nothing here is remediation.
 */
import type { FieldEntry } from '../inventory/inventory';
import type { FieldInventoryEntry } from '../writes/bulkCleanup';
import { assessInventory, type Finding } from './journey';

export const RECENT_USE_DAYS = 365;
export const STALE_SNAPSHOT_DAYS = 7;
const DAY = 86_400_000;
const PLACEHOLDER = ['present-in-snapshot-count'] as const;
export type SnapshotFacts = { readonly seq: number; readonly contentHash: string; readonly createdAtUtc: string; readonly fieldsState: string; readonly fieldsReason: string | null; readonly listsState: string; readonly fields: readonly FieldEntry[] | null };

const idsOf = (count: number | null): readonly string[] | null => (count === null ? null : count === 0 ? [] : PLACEHOLDER);
/** Maps stored entries to the cleanup coordinator's input. Locked and recently used fields are mapped as "in use" (they keep serving a duplicated name) and relabelled afterwards. */
export function entriesFromSnapshot(fields: readonly FieldEntry[], nowMs: number): { entries: FieldInventoryEntry[]; override: Map<string, string> } {
  const entries: FieldInventoryEntry[] = []; const override = new Map<string, string>();
  for (const f of fields) {
    if (f.c !== true) continue;                                                           // system fields are not in scope
    const recent = f.u === 'TRACKED' && f.d !== null && nowMs - Date.parse(`${f.d}T00:00:00Z`) < RECENT_USE_DAYS * DAY;
    const unparsableUse = f.u === 'TRACKED' && f.d === null;                                // tracked but no date: UNKNOWN recency, never a candidate
    if (f.r) override.set(f.i, 'LOCKED_FIELD'); else if (recent) override.set(f.i, 'RECENT_USE_TRACKED'); else if (unparsableUse) override.set(f.i, 'RECENT_USE_UNKNOWN');
    const held = override.has(f.i);
    entries.push({ fieldId: f.i, name: f.n, fieldType: f.t, state: 'ACTIVE', associations: { contextIds: held ? PLACEHOLDER : idsOf(f.x), projectIds: held ? PLACEHOLDER : f.x === null ? null : f.x === 0 ? [] : PLACEHOLDER, screenIds: held ? PLACEHOLDER : idsOf(f.s) } });
  }
  return { entries, override };
}
const OVERRIDE_TEXT: Readonly<Record<string, string>> = Object.freeze({ LOCKED_FIELD: 'Locked by the platform or an app; never proposed.', RECENT_USE_TRACKED: `The platform shows this field used within the last ${RECENT_USE_DAYS} days; never proposed.`, RECENT_USE_UNKNOWN: 'The last use is recorded without a date, so recency is UNKNOWN; never proposed.' });

export interface SnapshotFinding { readonly finding: Finding; readonly snapshot: { readonly seq: number; readonly contentHash16: string; readonly createdAtUtc: string; readonly ageDays: number | null; readonly stale: boolean; readonly complete: boolean; readonly incompleteReason: string | null }; readonly entries: readonly FieldInventoryEntry[] }
export function findingFromSnapshot(s: SnapshotFacts, nowMs: number): SnapshotFinding {
  const t = Date.parse(s.createdAtUtc); const age = Number.isFinite(t) ? Math.max(0, Math.floor((nowMs - t) / DAY)) : null;
  const incompleteReason = s.fields === null ? `the stored field list could not be loaded (${s.listsState})` : s.fieldsState !== 'COMPLETE' ? `the stored field list is ${s.fieldsState}${s.fieldsReason ? ` (${s.fieldsReason})` : ''}` : null;
  const { entries, override } = entriesFromSnapshot(s.fields ?? [], nowMs);
  const f = assessInventory(entries, incompleteReason !== null, incompleteReason);
  const excluded = f.excluded.map((e) => (override.has(e.fieldId) ? { ...e, reason: override.get(e.fieldId) as string, explanation: OVERRIDE_TEXT[override.get(e.fieldId) as string] } : e));
  const by: Record<string, number> = {}; for (const e of excluded) by[e.reason] = (by[e.reason] ?? 0) + 1;
  const stale = age === null || age > STALE_SNAPSHOT_DAYS;
  const finding: Finding = { ...f, excluded, excludedByReason: by, coverageLimitations: [...f.coverageLimitations, `Taken from stored inventory snapshot ${s.seq}${age === null ? '' : ` (${age} day(s) old)`}: only counts of screens and contexts are stored, and every field is re-read live before any change is proposed.`, ...(stale ? ['The snapshot is older than a week or its time is unreadable: collect the inventory again before relying on it.'] : [])] };
  return { finding, snapshot: { seq: s.seq, contentHash16: s.contentHash.slice(0, 16), createdAtUtc: s.createdAtUtc, ageDays: age, stale, complete: incompleteReason === null, incompleteReason }, entries };
}
