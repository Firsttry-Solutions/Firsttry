/**
 * Two-capture comparison of the extended configuration datasets (R77 slice CFG-CMP; XP01/XP02; pain points P04, P06, P08).
 * PURE. Reuses the ExtendedResult / CoverageState vocabulary of `extendedDatasets.ts` (COMPLETE, PARTIAL, NOT_PERMITTED, UNKNOWN, DISABLED) and the display model of `display.ts`; no new engine.
 * It compares two stored captures of the SAME installation (the previous and the current record of a dataset); it reads nothing from Jira and adds no scope.
 *
 * Rules (pinned by tests):
 *  - A dataset is COMPARED only when BOTH captures are COMPLETE. Any other combination (PARTIAL, NOT_PERMITTED, UNKNOWN, DISABLED, missing) is NOT_COMPARABLE with the reason and the state of each side.
 *    An unreadable or absent side is NEVER reported as "no change" or as "removed".
 *  - Overall status is NO_DATA, NOTHING_COMPARABLE, CHANGES_OBSERVED or NO_CHANGE_IN_COMPARED_DATASETS. The last wording is only produced when at least one dataset was compared AND it says that
 *    the other datasets stay unknown; it is never a statement about the whole site.
 *  - Bounded cost: at most MAX_SIDE_ITEMS per side per dataset, MAX_TOTAL_ITEMS across all datasets of one call (later datasets are NOT_COMPARABLE: BUDGET_EXHAUSTED), at most MAX_ENTRIES_PER_DATASET entries per
 *    dataset in the output with the exact omitted count.
 *  - Redaction: only the projected fields i, n, a, b, c survive; names are control-character stripped, cut to 120 and replaced by null when they look like a direct personal identifier.
 *  - Deterministic: entries ordered ADDED, REMOVED, CHANGED then by id (code-unit order); `comparisonHash` binds the content.
 *  - The audit log summary is not compared (its two captures cover different windows, so a difference would not be a configuration change).
 */
import { canonicalJson, sha256Hex } from '../canonical';
import { containsDirectIdentifier } from '../actorRef';
import { EXTENDED_DATASET_PLAN, type CoverageState, type ExtendedDatasetId, type ExtendedEntry } from './extendedDatasets';
import type { ReviewDisplay, ReviewRow, RowState } from './display';

export const MAX_SIDE_ITEMS = 2000;
export const MAX_TOTAL_ITEMS = 12000;
export const MAX_ENTRIES_PER_DATASET = 100;
export const NOT_COMPARED_BY_DESIGN: readonly ExtendedDatasetId[] = Object.freeze(['auditLogSummary']);

export interface Capture { readonly collectedAtUtc: string | null; readonly state: CoverageState; readonly reason: string | null; readonly items: readonly unknown[] }
export type SideState = CoverageState | 'MISSING';
export interface ChangeEntry { readonly kind: 'ADDED' | 'REMOVED' | 'CHANGED'; readonly id: string; readonly name: string | null; readonly changes?: readonly string[]; readonly before?: Readonly<Record<string, string | number | null>>; readonly after?: Readonly<Record<string, string | number | null>> }
export interface DatasetComparison {
  readonly id: ExtendedDatasetId; readonly label: string;
  readonly status: 'COMPARED' | 'NOT_COMPARABLE';
  readonly reason: string | null;
  readonly before: { readonly state: SideState; readonly collectedAtUtc: string | null; readonly count: number | null };
  readonly after: { readonly state: SideState; readonly collectedAtUtc: string | null; readonly count: number | null };
  readonly counts: { readonly added: number; readonly removed: number; readonly changed: number } | null;
  readonly entries: readonly ChangeEntry[]; readonly omitted: number;
}
export type OverallStatus = 'NO_DATA' | 'NOTHING_COMPARABLE' | 'CHANGES_OBSERVED' | 'NO_CHANGE_IN_COMPARED_DATASETS';
export interface ConfigComparison {
  readonly status: OverallStatus; readonly datasets: readonly DatasetComparison[];
  readonly compared: number; readonly notComparable: number; readonly statement: string; readonly comparisonHash: string;
}

const ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
const cleanName = (v: unknown): string | null => { if (typeof v !== 'string') return null; const s = v.replace(CONTROL, '').slice(0, 120); return s === '' || containsDirectIdentifier(s) ? null : s; };
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
const txt = (v: unknown): string | null => { if (typeof v !== 'string') return null; const s = v.replace(CONTROL, '').slice(0, 60); return s === '' || containsDirectIdentifier(s) ? null : s; };
interface Row { readonly id: string; readonly name: string | null; readonly a: number | null; readonly b: number | null; readonly c: string | null }
const project = (raw: unknown): Row | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Partial<ExtendedEntry> & Record<string, unknown>;
  if (typeof o.i !== 'string' || !ID_RE.test(o.i)) return null;
  return { id: o.i, name: cleanName(o.n), a: num(o.a), b: num(o.b), c: txt(o.c) };
};
const cmpId = (x: { id: string }, y: { id: string }): number => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);
const side = (c: Capture | null): { state: SideState; collectedAtUtc: string | null; count: number | null } => (c === null ? { state: 'MISSING', collectedAtUtc: null, count: null } : { state: c.state, collectedAtUtc: c.collectedAtUtc, count: c.state === 'COMPLETE' || c.state === 'PARTIAL' ? c.items.length : null });
const attrs = (r: Row): Record<string, string | number | null> => ({ name: r.name, a: r.a, b: r.b, c: r.c });

function compareOne(id: ExtendedDatasetId, label: string, before: Capture | null, after: Capture | null, budget: { left: number }): DatasetComparison {
  const base = { id, label, before: side(before), after: side(after), counts: null, entries: [] as ChangeEntry[], omitted: 0 };
  const nc = (reason: string): DatasetComparison => ({ ...base, status: 'NOT_COMPARABLE', reason });
  if (NOT_COMPARED_BY_DESIGN.includes(id)) return nc('NOT_COMPARED_BY_DESIGN_WINDOWED_DATA');
  if (before === null && after === null) return nc('NEVER_COLLECTED');
  if (before === null) return nc('NO_PREVIOUS_CAPTURE');
  if (after === null) return nc('NO_CURRENT_CAPTURE');
  if (before.state !== 'COMPLETE' || after.state !== 'COMPLETE') {
    const bad = after.state !== 'COMPLETE' ? after : before;
    return nc(`${after.state !== 'COMPLETE' ? 'CURRENT' : 'PREVIOUS'}_${bad.state}`);   // e.g. CURRENT_NOT_PERMITTED: never "no change"
  }
  if (!Array.isArray(before.items) || !Array.isArray(after.items)) return nc('ITEMS_MALFORMED');
  if (before.items.length > MAX_SIDE_ITEMS || after.items.length > MAX_SIDE_ITEMS) return nc('SIDE_TOO_LARGE');
  const cost = before.items.length + after.items.length;
  if (cost > budget.left) return nc('BUDGET_EXHAUSTED');
  budget.left -= cost;
  const index = (items: readonly unknown[]): Map<string, Row> | null => {
    const m = new Map<string, Row>();
    for (const raw of items) { const r = project(raw); if (r === null || m.has(r.id)) return null; m.set(r.id, r); }   // malformed or duplicate id: refuse rather than guess
    return m;
  };
  const bm = index(before.items), am = index(after.items);
  if (bm === null || am === null) return nc('ITEMS_MALFORMED');
  const added: ChangeEntry[] = [], removed: ChangeEntry[] = [], changed: ChangeEntry[] = [];
  for (const r of [...am.values()].sort(cmpId)) if (!bm.has(r.id)) added.push({ kind: 'ADDED', id: r.id, name: r.name, after: attrs(r) });
  for (const r of [...bm.values()].sort(cmpId)) {
    const n = am.get(r.id);
    if (!n) { removed.push({ kind: 'REMOVED', id: r.id, name: r.name, before: attrs(r) }); continue; }
    const ch = (['name', 'a', 'b', 'c'] as const).filter((k) => (k === 'name' ? r.name !== n.name : r[k] !== n[k]));
    if (ch.length) changed.push({ kind: 'CHANGED', id: r.id, name: n.name, changes: ch, before: attrs(r), after: attrs(n) });
  }
  const all = [...added, ...removed, ...changed.sort(cmpId)];
  return { ...base, status: 'COMPARED', reason: null, counts: { added: added.length, removed: removed.length, changed: changed.length }, entries: all.slice(0, MAX_ENTRIES_PER_DATASET), omitted: Math.max(0, all.length - MAX_ENTRIES_PER_DATASET) };
}

export const COMPARISON_STATEMENT = 'This compares two stored captures of the extended configuration datasets of this installation. A dataset is compared only when both captures were read COMPLETE; a dataset that was partly read, not permitted, unreadable, switched off or never captured is NOT_COMPARABLE and is never reported as unchanged. A name or attribute change is shown as a change, not as a removal and an addition. "No change" is stated only for the datasets that were compared.';

export function compareExtendedCaptures(captures: Readonly<Partial<Record<ExtendedDatasetId, { before: Capture | null; after: Capture | null }>>>, only?: readonly ExtendedDatasetId[]): ConfigComparison {
  const budget = { left: MAX_TOTAL_ITEMS };
  const plan = EXTENDED_DATASET_PLAN.filter((p) => only === undefined || only.includes(p.id));
  const datasets = plan.map((p) => compareOne(p.id, p.label, captures[p.id]?.before ?? null, captures[p.id]?.after ?? null, budget));
  const compared = datasets.filter((d) => d.status === 'COMPARED').length;
  const diffs = datasets.reduce((n, d) => n + (d.counts ? d.counts.added + d.counts.removed + d.counts.changed : 0), 0);
  const anyData = datasets.some((d) => d.before.state !== 'MISSING' || d.after.state !== 'MISSING');
  const status: OverallStatus = !anyData ? 'NO_DATA' : compared === 0 ? 'NOTHING_COMPARABLE' : diffs > 0 ? 'CHANGES_OBSERVED' : 'NO_CHANGE_IN_COMPARED_DATASETS';
  const body = { status, datasets, compared, notComparable: datasets.length - compared };
  return { ...body, statement: COMPARISON_STATEMENT, comparisonHash: sha256Hex(canonicalJson(body)) };
}

/** WS2: how old the CURRENT capture of each COMPARED dataset is. A dataset that was not compared has no freshness statement. Pure; the caller supplies the clock. */
export const COMPARISON_STALE_AFTER_DAYS = 7;
export interface ComparisonFreshness {
  readonly state: 'FRESH' | 'STALE' | 'UNKNOWN'; readonly staleAfterDays: number;
  readonly stale: ReadonlyArray<{ readonly id: ExtendedDatasetId; readonly collectedAtUtc: string; readonly ageDays: number }>; readonly unknown: readonly ExtendedDatasetId[]; readonly statement: string;
}
export function comparisonFreshness(c: ConfigComparison, nowMs: number): ComparisonFreshness {
  const stale: Array<{ id: ExtendedDatasetId; collectedAtUtc: string; ageDays: number }> = []; const unknown: ExtendedDatasetId[] = [];
  for (const d of c.datasets) {
    if (d.status !== 'COMPARED') continue;
    const t = d.after.collectedAtUtc === null ? NaN : Date.parse(d.after.collectedAtUtc);
    if (!Number.isFinite(t) || !Number.isFinite(nowMs)) { unknown.push(d.id); continue; }
    const age = Math.floor((nowMs - t) / 86_400_000);
    if (age > COMPARISON_STALE_AFTER_DAYS) stale.push({ id: d.id, collectedAtUtc: d.after.collectedAtUtc as string, ageDays: age });
  }
  const state = stale.length > 0 ? 'STALE' : unknown.length > 0 ? 'UNKNOWN' : c.compared === 0 ? 'UNKNOWN' : 'FRESH';
  return { state, staleAfterDays: COMPARISON_STALE_AFTER_DAYS, stale, unknown, statement: `Freshness is stated for the datasets that were compared only: a current capture older than ${COMPARISON_STALE_AFTER_DAYS} days is STALE, and a capture without a readable time is UNKNOWN. Collect again before relying on the comparison.` };
}

const row = (state: RowState, label: string, detail: string): ReviewRow => ({ state, label, detail });
export function comparisonDisplay(c: ConfigComparison, freshness: ComparisonFreshness | null): ReviewDisplay {
  return {
    id: 'configcomparison', title: 'Configuration comparison (previous and current capture)', statement: c.statement,
    sections: [
      { heading: `Overall: ${c.status} (${c.compared} compared, ${c.notComparable} not comparable)`, rows: c.datasets.map((d) => d.status === 'COMPARED'
        ? row(d.counts!.added + d.counts!.removed + d.counts!.changed > 0 ? 'ATTENTION' : 'OBSERVED', `${d.label}: ${d.counts!.added} added, ${d.counts!.removed} removed, ${d.counts!.changed} changed`, `Between ${d.before.collectedAtUtc ?? 'unknown time'} and ${d.after.collectedAtUtc ?? 'unknown time'}.${d.omitted > 0 ? ` ${d.omitted} more entries are not shown.` : ''}`)
        : row(d.after.state === 'NOT_PERMITTED' || d.before.state === 'NOT_PERMITTED' ? 'NOT_AVAILABLE' : 'UNKNOWN', `${d.label}: not comparable`, `Reason ${d.reason}. Previous capture ${d.before.state}, current capture ${d.after.state}. This is not a statement that nothing changed.`)) },
      ...(freshness ? [{ heading: `Freshness of the current capture: ${freshness.state}`, rows: freshness.state === 'FRESH' ? [row('OBSERVED', 'Compared datasets were captured within the last ' + freshness.staleAfterDays + ' days', freshness.statement)] : [...freshness.stale.map((s) => row('ATTENTION', `${s.id}: current capture is ${s.ageDays} days old`, `Captured ${s.collectedAtUtc}. ${freshness.statement}`)), ...freshness.unknown.map((u) => row('UNKNOWN', `${u}: capture time is not readable`, freshness.statement)), ...(freshness.stale.length + freshness.unknown.length === 0 ? [row('UNKNOWN', 'Nothing was compared, so there is no freshness to state', freshness.statement)] : [])] }] : []),
    ],
  };
}
