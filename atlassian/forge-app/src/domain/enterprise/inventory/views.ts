/**
 * Saved review views and the before/after report (R68 objective 4000, XP05/XP17; local proof). A view is a NAME plus an ordered list of review ids; the server maps ids to resolver keys so the
 * gadget only repeats the calls it is told to. Views are installation-wide (no person is recorded), versioned as immutable hash-linked entries, and limited in number and size.
 * The before/after report is the semantic diff of two stored inventory versions in plain words and as a plain-text file; it never says who changed anything.
 */
import { canonicalJson, contentHashOf, type Validation, fail } from '../canonical';
import type { InventoryDiff } from './inventory';

export const REVIEW_CATALOGUE: Readonly<Record<string, { readonly key: string; readonly title: string }>> = Object.freeze({
  health: { key: 'ft_getHealthQueue_v1', title: 'Health work queue' }, access: { key: 'ft_getEffectiveAccessReview_v1', title: 'Effective access review' },
  dependencies: { key: 'ft_getDependencyImpact_v1', title: 'Dependencies' }, drift: { key: 'ft_getDriftMonitor_v1', title: 'Change between collections' },
  hygiene: { key: 'ft_getHygieneView_v1', title: 'Group and account hygiene' }, inventory: { key: 'ft_getInventorySnapshot_v1', title: 'Field inventory' },
  change: { key: 'ft_getBeforeAfter_v1', title: 'Before and after report' }, licence: { key: 'ft_getLicenceCandidates_v1', title: 'Licence review candidates' }, sharing: { key: 'ft_getSharingInventory_v1', title: 'Filters and dashboards' }, disclosure: { key: 'ft_getAppDisclosure_v1', title: 'What this app reads and stores' },
});
export const REVIEW_IDS: readonly string[] = Object.freeze(Object.keys(REVIEW_CATALOGUE));
export const MAX_VIEWS = 10; export const MAX_REVIEWS_PER_VIEW = 8;
export const VIEW_NAME = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,39}$/;
export interface ReviewView { readonly name: string; readonly reviews: readonly string[] }
export const BUILT_IN_VIEWS: readonly ReviewView[] = Object.freeze([
  { name: 'Overview', reviews: ['health', 'access'] }, { name: 'Configuration', reviews: ['inventory', 'dependencies', 'drift', 'change'] },
  { name: 'Accounts and groups', reviews: ['hygiene', 'licence', 'inventory'] }, { name: 'All reviews', reviews: [...REVIEW_IDS] },
]);
export interface ViewsEntry { readonly schemaVersion: 1; readonly seq: number; readonly views: readonly ReviewView[]; readonly previous: { readonly seq: number; readonly contentHash: string } | null; readonly savedAtUtc: string; readonly contentHash: string }
const body = (e: Omit<ViewsEntry, 'contentHash'>) => ({ schemaVersion: e.schemaVersion, seq: e.seq, views: e.views, previous: e.previous, savedAtUtc: e.savedAtUtc });

/** Validates the views a client wants to save: unknown ids, duplicates, names that collide with built-in views, size and count are refused (never silently dropped). */
export function validateViews(input: unknown): Validation<ReviewView[]> {
  if (!Array.isArray(input) || input.length > MAX_VIEWS) return fail('VIEWS_COUNT_INVALID');
  const out: ReviewView[] = []; const names = new Set<string>(BUILT_IN_VIEWS.map((v) => v.name.toLowerCase()));
  for (const v of input) {
    if (!v || typeof v !== 'object' || Object.keys(v).sort().join() !== 'name,reviews') return fail('VIEW_SHAPE_INVALID');
    const { name, reviews } = v as { name: unknown; reviews: unknown };
    if (typeof name !== 'string' || !VIEW_NAME.test(name)) return fail('VIEW_NAME_INVALID');
    if (names.has(name.toLowerCase())) return fail('VIEW_NAME_NOT_UNIQUE');
    names.add(name.toLowerCase());
    if (!Array.isArray(reviews) || reviews.length < 1 || reviews.length > MAX_REVIEWS_PER_VIEW || new Set(reviews).size !== reviews.length || !reviews.every((r) => typeof r === 'string' && REVIEW_IDS.includes(r))) return fail('VIEW_REVIEWS_INVALID');
    out.push({ name, reviews: reviews as string[] });
  }
  return { ok: true, value: out };
}
export function createViewsEntry(i: { seq: number; views: readonly ReviewView[]; savedAtUtc: string }, previous: ViewsEntry | null): ViewsEntry {
  const b = { schemaVersion: 1 as const, seq: i.seq, views: i.views, previous: previous ? { seq: previous.seq, contentHash: previous.contentHash } : null, savedAtUtc: i.savedAtUtc };
  return { ...b, contentHash: contentHashOf(body(b)) };
}
export function validateViewsEntry(v: unknown): ViewsEntry | null {
  const e = v as ViewsEntry | null;
  if (!e || typeof e !== 'object' || e.schemaVersion !== 1 || !Number.isInteger(e.seq) || e.seq < 1 || typeof e.savedAtUtc !== 'string' || typeof e.contentHash !== 'string') return null;
  const ok = validateViews(e.views); if (ok.ok === false) return null;
  if ((e.seq === 1) !== (e.previous === null)) return null;
  return e.contentHash === contentHashOf(body(e)) ? e : null;
}
export const resolveView = (v: ReviewView) => ({ name: v.name, reviews: v.reviews.map((id) => ({ id, key: REVIEW_CATALOGUE[id].key, title: REVIEW_CATALOGUE[id].title })) });

export interface BeforeAfterMeta { readonly fromSeq: number; readonly toSeq: number; readonly fromAtUtc: string; readonly toAtUtc: string }
const sec = (label: string, d: any): string[] => (d.status === 'COMPARED'
  ? [`${label}: ${d.added.length} added, ${d.removed.length} removed, ${d.changed.length} changed.`, ...d.added.slice(0, 20).map((x: any) => `  + ${x.name} (${x.id})`), ...d.removed.slice(0, 20).map((x: any) => `  - ${x.name} (${x.id})`), ...d.changed.slice(0, 20).map((x: any) => `  ~ ${x.id}: ${x.changes.join(', ')}`)]
  : [`${label}: not comparable (${d.reason}). No change is inferred.`]);
/** Plain-text before/after report. Deterministic for the same diff. */
export function beforeAfterText(d: InventoryDiff, m: BeforeAfterMeta): string {
  const acc = d.accounts.status === 'COMPARED' ? `Accounts: total ${d.accounts.delta.total >= 0 ? '+' : ''}${d.accounts.delta.total}, active ${d.accounts.delta.active >= 0 ? '+' : ''}${d.accounts.delta.active}, inactive ${d.accounts.delta.inactive >= 0 ? '+' : ''}${d.accounts.delta.inactive}.` : `Accounts: not comparable (${d.accounts.reason}).`;
  return [`FirstTry configuration before and after`, `From version ${m.fromSeq} (${m.fromAtUtc}) to version ${m.toSeq} (${m.toAtUtc}).`, '', acc, ...sec('Fields', d.fields), ...sec('Trashed fields', d.trashedFields), ...sec('Groups (catalogue)', d.groupCatalogue), ...sec('Issue types', d.issueTypes), ...sec('Permission schemes', d.schemes), '',
    d.statement, `Comparison hash: ${d.diffHash}`].join('\n');
}
export const reportFingerprint = (text: string): string => contentHashOf({ k: 'ft.report@1', text }).slice(0, 16);
export const _canon = canonicalJson;
