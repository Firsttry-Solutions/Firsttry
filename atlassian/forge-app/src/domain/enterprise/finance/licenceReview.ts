/**
 * Licence and seat REVIEW with an owner-priced cost model (R77 FEAT-FIN; XP08 candidates, XP09 financial value). PURE: no clock, no storage, no Jira call, no platform import.
 *
 * What it uses: ALREADY STORED evidence only (account counts of the newest committed run; the stored `licence` and `groupMemberCounts` extended datasets when the flag-gated collection has written them).
 * What it never does: invent a price, a saving or a last-active date. A price exists only when the ADMINISTRATOR types one into the request; nothing is stored. The result is arithmetic on that
 * input and the stored counts, shown as POTENTIAL and UNVERIFIED: it is not a saving, not a quote, and not an Atlassian billing figure. No account identifier, no group name and no member list is read or returned.
 */
import type { ExtendedEntry, ExtendedResult } from '../inventory/extendedDatasets';
import type { AccountCounts } from '../access/utilisation';
import { reconcile } from '../access/utilisation';
import type { RunPoint } from '../access/utilisation';
import { buildRealisedSavings, parseCompare, REALISED_LABEL, type CompareRequest, type RealisedSavings } from './realisedSavings';
import type { ReviewDisplay, ReviewRow, ReviewSection, RowState } from '../inventory/display';

export const PERIODS = ['MONTH', 'YEAR'] as const;
export type Period = typeof PERIODS[number];
export const MAX_PRICE_MINOR = 100_000_000;            // 1,000,000.00 per seat per period: a typing guard, not a market statement
export const DATA_CLASSES = Object.freeze({
  OWNER_ENTERED: 'Typed in by the administrator for this request (price, currency, period, assumption). Not read from Jira or Atlassian, not stored, not verified.',
  OBSERVED: 'Counts FirstTry read from Jira in a collection it already stored. Never a price, never a saving.',
  POTENTIAL_UNVERIFIED: 'Arithmetic on the two classes above. A possible range, not a saving, not a quote, not an Atlassian billing figure.',
} as const);
export type DataClass = keyof typeof DATA_CLASSES;
export const MAX_ROLES = 50;
export const MAX_COUNT = 10_000_000;                   // a count above this is treated as UNKNOWN, never summed: keeps every sum and product exact
export const POTENTIAL_LABEL = 'POTENTIAL, UNVERIFIED';
export const PRICE_NOT_ENTERED = 'No price per seat was entered, so no cost figure is shown. FirstTry has no built-in price.';
export const INTEGRITY_UNPINNED = 'The content hash was computed by the app over this document body and is not anchored to any separate reference. It helps detect accidental change and checks internal consistency only; it is not tamper-evident and does not show who produced the file or that FirstTry produced it.';
export const MODEL_DISCLAIMER = 'This is arithmetic on the price you entered and counts stored from Jira. It is not a saving, not a quote, and not a statement of what Atlassian will bill. Plan tiers, discounts, product bundles, contract terms and whether any seat can actually be released are not known to FirstTry.';

export interface PriceInput { readonly amountMinor: number; readonly currency: string; readonly period: Period }
export interface PriceRequest { readonly price: PriceInput | null; readonly assumeInactiveHoldSeats: boolean; /** XP09: present only when the administrator asked to compare two committed collections. */ readonly compare?: CompareRequest; readonly assumeActiveHoldSeats?: true }
export type ParsedRequest = { ok: true; value: PriceRequest } | { ok: false; reasons: string[] };

/** Strict request parse. `price` is `{amount:'12.50', currency:'EUR', period:'MONTH'|'YEAR'}`; the amount is a decimal STRING (no float), at most 2 decimals, greater than 0. */
export function parseLicenceRequest(p: Record<string, unknown>): ParsedRequest {
  if (!Object.keys(p).every((k) => k === 'price' || k === 'assumeInactiveHoldSeats' || k === 'compare' || k === 'assumeActiveHoldSeats')) return { ok: false, reasons: ['REQUEST_UNKNOWN_FIELD'] };
  if (p.assumeInactiveHoldSeats !== undefined && typeof p.assumeInactiveHoldSeats !== 'boolean') return { ok: false, reasons: ['ASSUMPTION_INVALID'] };
  if (p.assumeActiveHoldSeats !== undefined && typeof p.assumeActiveHoldSeats !== 'boolean') return { ok: false, reasons: ['ASSUMPTION_INVALID'] };
  const assume = p.assumeInactiveHoldSeats === true;
  const activeAssume = p.assumeActiveHoldSeats === true;
  let compare: CompareRequest | undefined;
  if (p.compare !== undefined) { const c = parseCompare(p.compare); if ('reasons' in c) return { ok: false, reasons: c.reasons }; compare = c.value; }
  if (activeAssume && compare === undefined) return { ok: false, reasons: ['ASSUMPTION_NEEDS_COMPARE'] };
  const extra = { ...(compare ? { compare } : {}), ...(activeAssume ? { assumeActiveHoldSeats: true as const } : {}) };
  if (p.price === undefined || p.price === null) return assume || activeAssume ? { ok: false, reasons: ['ASSUMPTION_NEEDS_PRICE'] } : { ok: true, value: { price: null, assumeInactiveHoldSeats: false, ...extra } };
  const o = p.price;
  if (typeof o !== 'object' || Array.isArray(o) || !Object.keys(o as object).every((k) => k === 'amount' || k === 'currency' || k === 'period')) return { ok: false, reasons: ['PRICE_INVALID'] };
  const { amount, currency, period } = o as Record<string, unknown>;
  if (typeof amount !== 'string' || !/^\d{1,7}(\.\d{1,2})?$/.test(amount)) return { ok: false, reasons: ['PRICE_AMOUNT_INVALID'] };
  const [w, f = ''] = amount.split('.'); const minor = Number(w) * 100 + Number(f.padEnd(2, '0'));
  if (!Number.isSafeInteger(minor) || minor <= 0 || minor > MAX_PRICE_MINOR) return { ok: false, reasons: ['PRICE_AMOUNT_OUT_OF_RANGE'] };
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return { ok: false, reasons: ['PRICE_CURRENCY_INVALID'] };
  if (typeof period !== 'string' || !(PERIODS as readonly string[]).includes(period)) return { ok: false, reasons: ['PRICE_PERIOD_INVALID'] };
  return { ok: true, value: { price: { amountMinor: minor, currency, period: period as Period }, assumeInactiveHoldSeats: assume, ...extra } };
}
export const formatMinor = (m: number | bigint): string => { const b = BigInt(m); return `${b / 100n}.${String(b % 100n).padStart(2, '0')}`; };

export type Coverage = 'COMPLETE' | 'PARTIAL' | 'NOT_PERMITTED' | 'UNKNOWN' | 'DISABLED' | 'NOT_COLLECTED';
export interface LicenceReviewInput {
  readonly accounts: { readonly runId: string; readonly collectedAtUtc: string; readonly state: 'COMPLETE' | 'PARTIAL' | 'UNKNOWN'; readonly counts: AccountCounts } | null;
  readonly flagEnabled: boolean;
  readonly licence: ExtendedResult | null;
  readonly licenceCollectedAtUtc?: string | null;
  readonly groupCounts: ExtendedResult | null;
  readonly request: PriceRequest;
  /** Newest committed, readable collections (the existing utilisation series). Optional so older callers are unchanged. */
  readonly series?: readonly RunPoint[];
}
export interface RoleRow { readonly key: string; readonly name: string; readonly usersCounted: number | null; readonly seats: number | null; readonly unlimited: boolean; readonly unassignedSeats: number | null; readonly overSeats: number | null }
export interface Candidate { readonly id: 'UNASSIGNED_SEATS' | 'INACTIVE_STATE_ACCOUNTS'; readonly count: number | null; readonly countBasis: 'EXACT' | 'LOWER_BOUND' | 'UNKNOWN'; readonly includedInRange: boolean; readonly why: string }
export interface Range { readonly from: string; readonly to: string | null; readonly toReason: string | null; readonly currency: string; readonly period: Period; readonly label: typeof POTENTIAL_LABEL }
export interface LicenceReviewModel {
  readonly accounts: { readonly state: 'COMPLETE' | 'PARTIAL' | 'UNKNOWN' | 'NOT_AVAILABLE'; readonly runId: string | null; readonly collectedAtUtc: string | null; readonly counts: AccountCounts | null; readonly reconciles: boolean | null }
  readonly licence: { readonly state: Coverage; readonly reason: string | null; readonly collectedAtUtc: string | null; readonly roles: readonly RoleRow[]; readonly rolesTruncated: boolean }
  readonly groups: { readonly state: Coverage; readonly groupsRead: number | null; readonly zeroMember: number | null }
  readonly candidates: readonly Candidate[]
  readonly priceEntered: boolean
  readonly ownerEntered: { readonly price: { readonly amount: string; readonly currency: string; readonly period: Period } | null; readonly assumeInactiveHoldSeats: boolean }
  readonly dataClasses: typeof DATA_CLASSES
  readonly assumptions: readonly string[]
  readonly range: Range | null
  /** The collections an administrator can pick for a comparison (ids and times only), newest last. */
  readonly collections?: readonly { readonly runId: string; readonly collectedAtUtc: string; readonly coverage: 'COMPLETE' | 'PARTIAL' | 'UNKNOWN' }[]
  /** XP09: present only when a comparison was requested. */
  readonly realised?: RealisedSavings
  readonly unknown: readonly { readonly datum: string; readonly reason: string }[]
}

const coverageOf = (flag: boolean, r: ExtendedResult | null): Coverage => (!flag ? 'DISABLED' : r === null ? 'NOT_COLLECTED' : r.state === 'DISABLED' ? 'DISABLED' : r.state);
const num = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_COUNT ? v : null);
function roleOf(e: ExtendedEntry): RoleRow {
  const unlimited = e.c === 'UNLIMITED', users = num(e.a), seats = unlimited ? null : num(e.b);
  return { key: e.i, name: e.n, usersCounted: users, seats, unlimited, unassignedSeats: users !== null && seats !== null && seats >= users ? seats - users : users !== null && seats !== null ? 0 : null, overSeats: users !== null && seats !== null && users > seats ? users - seats : null };
}
const FIXED_UNKNOWN: ReadonlyArray<{ datum: string; reason: string }> = Object.freeze([
  { datum: 'Last active / last login', reason: 'Not read with the current permissions. An active account may be unused; no account is called inactive on activity.' },
  { datum: 'Group membership of any single account', reason: 'Not stored, so accounts with no group membership cannot be counted. Only member COUNTS per group exist, and only when that dataset was collected.' },
  { datum: 'Whether a deactivated account holds a seat', reason: 'Jira reports the account state. Whether that account is billed is not read.' },
  { datum: 'Price, plan tier, discounts and contract terms', reason: 'Not read. A price is used only if the administrator enters it for this request, and it is not stored.' },
]);

export function buildLicenceReview(i: LicenceReviewInput): LicenceReviewModel {
  const a = i.accounts;
  const accounts: LicenceReviewModel['accounts'] = a ? { state: a.state, runId: a.runId, collectedAtUtc: a.collectedAtUtc, counts: a.counts, reconciles: reconcile(a.counts).ok } : { state: 'NOT_AVAILABLE', runId: null, collectedAtUtc: null, counts: null, reconciles: null };
  const lc = coverageOf(i.flagEnabled, i.licence);
  const shown = lc === 'COMPLETE' || lc === 'PARTIAL';
  const all = shown && i.licence ? i.licence.items.map(roleOf) : [];
  const roles = all.slice(0, MAX_ROLES);
  const lic: LicenceReviewModel['licence'] = { state: lc, reason: i.licence?.reason ?? (i.flagEnabled ? null : 'FLAG_OFF'), collectedAtUtc: i.licence ? (i.licenceCollectedAtUtc ?? null) : null, roles, rolesTruncated: all.length > MAX_ROLES };
  const gc = coverageOf(i.flagEnabled, i.groupCounts);
  const gShown = gc === 'COMPLETE' || gc === 'PARTIAL';
  const groups: LicenceReviewModel['groups'] = { state: gc, groupsRead: gShown && i.groupCounts ? i.groupCounts.items.length : null, zeroMember: gShown && i.groupCounts ? i.groupCounts.items.filter((e) => e.a === 0).length : null };

  const candidates: Candidate[] = [];
  // Unassigned seats: seats the role allows minus users counted. Exact only when every role was read; a partial read gives a lower bound.
  const finite = roles.filter((r) => r.unassignedSeats !== null);
  const unassigned = finite.reduce((s, r) => s + (r.unassignedSeats ?? 0), 0);
  const uExact = lc === 'COMPLETE' && !lic.rolesTruncated && roles.every((r) => r.unlimited || r.unassignedSeats !== null);
  candidates.push({ id: 'UNASSIGNED_SEATS', count: shown && finite.length > 0 ? unassigned : shown ? 0 : null, countBasis: !shown ? 'UNKNOWN' : uExact ? 'EXACT' : 'LOWER_BOUND', includedInRange: true,
    why: !shown ? 'Seat counts per application role were not read (see the licence state).' : 'Seats an application role allows minus the users counted in it. A role with unlimited seats contributes none.' });
  // Deactivated accounts of the Atlassian type: whether they hold a seat is UNKNOWN; they enter the range only on the administrator's stated assumption.
  // Counts that do not reconcile or give a negative difference are not trusted: the candidate is UNKNOWN, never a negative or invented number.
  const diff = a ? a.counts.byType.atlassian - a.counts.activeByType.atlassian : null;
  const inactiveAtl = a && accounts.reconciles === true && diff !== null && Number.isSafeInteger(diff) && diff >= 0 && diff <= MAX_COUNT ? diff : null;
  candidates.push({ id: 'INACTIVE_STATE_ACCOUNTS', count: inactiveAtl, countBasis: inactiveAtl === null ? 'UNKNOWN' : a!.state === 'COMPLETE' ? 'EXACT' : 'LOWER_BOUND', includedInRange: i.request.assumeInactiveHoldSeats,
    why: 'Atlassian-type accounts whose state Jira reports as inactive. Customer and app accounts are not counted. Whether such an account holds a seat is UNKNOWN.' });

  const assumptions = [
    'The price per seat is the one you entered for this request; FirstTry did not look it up and does not store it.',
    'Every candidate in the range is assumed to be removable at exactly that price: tier steps, minimum purchases and discounts are ignored.',
    'Candidate classes are assumed not to overlap; the figures are added.',
    ...(i.request.assumeInactiveHoldSeats ? ['You stated that deactivated Atlassian-type accounts hold seats; FirstTry cannot confirm it.'] : []),
  ];

  let range: Range | null = null;
  const p = i.request.price;
  if (p) {
    const inc = candidates.filter((c) => c.includedInRange);
    const blockers = inc.filter((c) => c.countBasis !== 'EXACT' || c.count === null);
    const toReason = blockers.length > 0 ? `Upper figure UNKNOWN: ${blockers.map((c) => `${c.id} is ${c.countBasis === 'UNKNOWN' ? 'not known' : 'only a lower bound (partial read)'}`).join('; ')}.` : null;
    const total = blockers.length > 0 ? null : inc.reduce((s, c) => s + (c.count ?? 0), 0);
    range = { from: '0.00', to: total === null ? null : formatMinor(BigInt(total) * BigInt(p.amountMinor)), toReason, currency: p.currency, period: p.period, label: POTENTIAL_LABEL };
  }
  const series = i.series ?? [];
  return { accounts, licence: lic, groups, candidates, priceEntered: p !== null, ownerEntered: { price: p ? { amount: formatMinor(p.amountMinor), currency: p.currency, period: p.period } : null, assumeInactiveHoldSeats: i.request.assumeInactiveHoldSeats }, dataClasses: DATA_CLASSES, assumptions, range, unknown: FIXED_UNKNOWN,
    ...(i.series ? { collections: series.map((x) => ({ runId: x.runId, collectedAtUtc: x.collectedAtUtc, coverage: x.state })) } : {}),
    ...(i.request.compare ? { realised: buildRealisedSavings(series, i.request.compare, p, i.request.assumeActiveHoldSeats === true) } : {}) };
}

// ---- display (server-built; the gadget only renders) ----
const row = (state: RowState, label: string, detail: string): ReviewRow => ({ state, label, detail });
const covState = (c: Coverage): RowState => (c === 'COMPLETE' ? 'OBSERVED' : c === 'PARTIAL' ? 'PARTIAL' : c === 'NOT_PERMITTED' ? 'NOT_PERMITTED' : c === 'UNKNOWN' ? 'UNKNOWN' : 'NOT_AVAILABLE');
const COV_TEXT: Readonly<Record<Coverage, string>> = Object.freeze({
  COMPLETE: 'Every entry was read.', PARTIAL: 'Only part was read: counts are lower bounds, never totals.', NOT_PERMITTED: 'FirstTry does not have permission to read this. Nothing is known about it; this is not an empty list.',
  UNKNOWN: 'It could not be read or understood. Nothing is known about it.', DISABLED: 'Reading this is switched off. Nothing is known about it.', NOT_COLLECTED: 'It has not been collected. Nothing is known about it.',
});
const CAND_LABEL: Readonly<Record<Candidate['id'], string>> = { UNASSIGNED_SEATS: 'Seats not assigned to a user', INACTIVE_STATE_ACCOUNTS: 'Inactive-state Atlassian accounts' };

export function licenceReviewDisplay(m: LicenceReviewModel): ReviewDisplay {
  const acc: ReviewSection = { heading: 'Accounts (counts only) [OBSERVED]', rows: m.accounts.counts === null
    ? [row('NOT_AVAILABLE', 'No committed collection', 'Run a collection first. Nothing is shown rather than a zero that could be mistaken for no accounts.')]
    : [row(m.accounts.state === 'COMPLETE' ? 'OBSERVED' : m.accounts.state === 'PARTIAL' ? 'PARTIAL' : 'UNKNOWN', `Accounts ${m.accounts.counts.total}: active ${m.accounts.counts.active}, inactive ${m.accounts.counts.inactive}`,
        `Collection ${m.accounts.runId} at ${m.accounts.collectedAtUtc}. Coverage ${m.accounts.state}${m.accounts.state === 'COMPLETE' ? '' : ': the real number of accounts may be higher'}. Atlassian ${m.accounts.counts.byType.atlassian} (active ${m.accounts.counts.activeByType.atlassian}), customer ${m.accounts.counts.byType.customer}, app ${m.accounts.counts.byType.app}, other ${m.accounts.counts.byType.other}. Inactive means the state Jira reports, not that the person stopped using Jira.`),
       row(m.accounts.reconciles ? 'OBSERVED' : 'ATTENTION', m.accounts.reconciles ? 'Counts reconcile' : 'Counts do not reconcile', 'Total = active + inactive = sum of account types.')] };
  const lic: ReviewSection = { heading: 'Seats by application role [OBSERVED]', rows: [row(covState(m.licence.state), `Licence data: ${m.licence.state}`, `${m.licence.collectedAtUtc ? `Collected ${m.licence.collectedAtUtc}; it can be older than the account counts. ` : ''}${COV_TEXT[m.licence.state]}${m.licence.state === 'NOT_PERMITTED' || m.licence.state === 'DISABLED' || m.licence.state === 'NOT_COLLECTED' ? ' Reading application roles needs a Jira permission the app does not hold today and an administrator-enabled collection.' : ''}`),
    ...m.licence.roles.map((r) => row(r.overSeats !== null ? 'ATTENTION' : 'OBSERVED', `${r.name}: ${r.usersCounted ?? 'users unknown'} user(s)`, r.unlimited ? 'Seats: unlimited.' : r.seats === null ? 'Seats: not stated.' : `Seats ${r.seats}; ${r.overSeats !== null ? `${r.overSeats} more user(s) than seats` : `${r.unassignedSeats} not assigned`}.`)),
    ...(m.licence.rolesTruncated ? [row('PARTIAL', 'Role list cut', `Only the first ${MAX_ROLES} roles are shown.`)] : [])] };
  const grp: ReviewSection = { heading: 'Groups (member counts only) [OBSERVED]', rows: [row(covState(m.groups.state), `Group member counts: ${m.groups.state}`, m.groups.groupsRead === null ? COV_TEXT[m.groups.state] : `${m.groups.groupsRead} group(s) read; ${m.groups.zeroMember} with no members${m.groups.state === 'PARTIAL' ? ' (at least; the read was partial)' : ''}. Names and members are not stored.`)] };
  const cand: ReviewSection = { heading: 'Review candidates (a place to start, not a finding) [OBSERVED counts]', rows: m.candidates.map((c) => row(c.count === null ? 'UNKNOWN' : c.countBasis === 'EXACT' ? 'ATTENTION' : 'PARTIAL', `${CAND_LABEL[c.id]}: ${c.count === null ? 'unknown' : `${c.countBasis === 'LOWER_BOUND' ? 'at least ' : ''}${c.count}`}`, `${c.why}${c.id === 'INACTIVE_STATE_ACCOUNTS' ? (c.includedInRange ? ' Included in the range below on your stated assumption.' : ' Not included in any figure below.') : ''}`)) };
  const cost: ReviewSection = { heading: `Cost model (${POTENTIAL_LABEL}) [POTENTIAL_UNVERIFIED]`, rows: m.range === null
    ? [row('NOT_AVAILABLE', 'No price entered', PRICE_NOT_ENTERED)]
    : [row(m.range.to === null ? 'UNKNOWN' : 'ATTENTION', `${POTENTIAL_LABEL}: 0.00 to ${m.range.to ?? 'UNKNOWN'} ${m.range.currency} per ${m.range.period.toLowerCase()}`, m.range.to === null ? `${m.range.toReason} The lower figure is 0.00 because nothing is verified.` : `Lower figure 0.00 because nothing is verified; the upper figure is the price you entered times the included candidates. ${MODEL_DISCLAIMER}`),
       ...m.assumptions.map((t, n) => row('UNKNOWN', `Assumption ${n + 1}`, t))] };
  const own: ReviewSection = { heading: 'Your input [OWNER_ENTERED]', rows: m.ownerEntered.price === null
    ? [row('NOT_AVAILABLE', 'Price per seat: not entered', `${PRICE_NOT_ENTERED} ${DATA_CLASSES.OWNER_ENTERED}`)]
    : [row('UNKNOWN', `Price per seat you entered: ${m.ownerEntered.price.amount} ${m.ownerEntered.price.currency} per ${m.ownerEntered.price.period.toLowerCase()}`, `${DATA_CLASSES.OWNER_ENTERED}`),
       row('UNKNOWN', `Seats held by inactive-state accounts: ${m.ownerEntered.assumeInactiveHoldSeats ? 'assumed by you' : 'not assumed'}`, 'FirstTry cannot confirm this either way.')] };
  const rs = m.realised;
  const colls: ReviewRow[] = (m.collections ?? []).length === 0 ? [] : [row('OBSERVED', `Committed collections you can compare: ${(m.collections ?? []).length}`, (m.collections ?? []).map((c) => `${c.runId} at ${c.collectedAtUtc} (${c.coverage})`).join('; '))];
  const real: ReviewSection | null = rs ? { heading: `Change between two collections (${REALISED_LABEL}) [OBSERVED_DELTA / OWNER_PRICED_DELTA_UNVERIFIED]`, rows: [
    row(rs.before.found ? 'OBSERVED' : 'UNKNOWN', `Before: ${rs.before.runId}`, rs.before.found ? `Collected ${rs.before.collectedAtUtc}; coverage ${rs.before.coverage}; counts ${rs.before.reconciles ? 'reconcile' : 'do not reconcile'}.` : 'Not among the newest committed collections.'),
    row(rs.after.found ? 'OBSERVED' : 'UNKNOWN', `After: ${rs.after.runId}`, rs.after.found ? `Collected ${rs.after.collectedAtUtc}; coverage ${rs.after.coverage}; counts ${rs.after.reconciles ? 'reconcile' : 'do not reconcile'}.` : 'Not among the newest committed collections.'),
    ...(rs.delta === null ? [row('UNKNOWN', 'Change: UNKNOWN', `No change is stated because ${rs.unknownReasons.join(', ')}. A comparison needs two committed, COMPLETE, reconciling collections with the second strictly later.`)]
      : [row('OBSERVED', `Active Atlassian-type accounts: ${rs.delta.activeAtlassian >= 0 ? '+' : ''}${rs.delta.activeAtlassian}`, `Total active accounts ${rs.delta.active >= 0 ? '+' : ''}${rs.delta.active}; inactive-state accounts ${rs.delta.inactiveState >= 0 ? '+' : ''}${rs.delta.inactiveState}; total accounts ${rs.delta.total >= 0 ? '+' : ''}${rs.delta.total}. Inactive-state means the state Jira reports, not that the person stopped using Jira.`)]),
    rs.figure ? row('ATTENTION', `${REALISED_LABEL}: ${rs.figure.amount} ${rs.figure.currency} per ${rs.figure.period.toLowerCase()}`, `${rs.figure.basis} Not a verified saving and not an Atlassian billing figure.`)
      : row('NOT_AVAILABLE', 'No currency figure', rs.figureReason === 'PRICE_NOT_ENTERED' ? PRICE_NOT_ENTERED : rs.figureReason === 'SEAT_ASSUMPTION_NOT_STATED' ? 'You entered a price but did not state that each active Atlassian-type account holds one billed seat, so no figure is shown.' : 'The change is UNKNOWN, so no figure is shown.'),
    ...rs.limits.map((t, n) => row('UNKNOWN', `Limit ${n + 1}`, t))] } : null;
  const unk: ReviewSection = { heading: 'Not read', rows: m.unknown.map((u) => row('UNKNOWN', u.datum, u.reason)) };
  return { id: 'licencereview', title: 'Licence and seat review', statement: 'Three kinds of data are kept apart: OWNER_ENTERED (what you typed), OBSERVED (counts read from Jira and already stored) and POTENTIAL_UNVERIFIED (arithmetic on both; not a saving). Nothing is collected or changed, no account is named, and no figure here is a verified saving.', sections: [own, acc, ...(colls.length ? [{ heading: 'Committed collections [OBSERVED]', rows: colls }] : []), lic, grp, cand, cost, ...(real ? [real] : []), unk] };
}

// ---- CSV (RFC 4180; spreadsheet formula characters neutralised) ----
export const csvCell = (v: string | number | null): string => {
  let s = v === null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  s = s.replace(/([\r\n])(?=[=+\-@\t\r])/g, "$1'");   // a line that begins inside a quoted cell is neutralised too (line-splitting consumers read it as a new row)
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
/** Flat rows: section, item, state, value, note. The notice rows come first so a spreadsheet user sees the limits before any figure. */
export function licenceReviewCsv(m: LicenceReviewModel, contentHash: string): string {
  const rows: Array<Array<string | number | null>> = [['section', 'item', 'state', 'value', 'note', 'data_class']];
  rows.push(['NOTICE', 'figures', m.range ? POTENTIAL_LABEL : 'NO_PRICE_ENTERED', null, m.range ? MODEL_DISCLAIMER : PRICE_NOT_ENTERED]);
  rows.push(['NOTICE', 'integrity', 'UNPINNED_HASH', contentHash, INTEGRITY_UNPINNED]);
  if (m.ownerEntered.price) rows.push(['REQUEST', 'price_per_seat', 'OWNER_ENTERED', m.ownerEntered.price.amount, `${m.ownerEntered.price.currency} per ${m.ownerEntered.price.period.toLowerCase()}; typed by the administrator, not read from Jira or Atlassian`], ['REQUEST', 'assume_inactive_hold_seats', 'OWNER_ENTERED', m.ownerEntered.assumeInactiveHoldSeats ? 'true' : 'false', 'stated by the administrator; FirstTry cannot confirm it']);
  if (m.realised && m.ownerEntered.price) rows.push(['REQUEST', 'assume_active_hold_seats', 'OWNER_ENTERED', m.realised.assumedActiveHoldSeats ? 'true' : 'false', 'stated by the administrator for the comparison; FirstTry cannot confirm it']);
  if (m.accounts.counts) { const c = m.accounts.counts; rows.push(['ACCOUNTS', 'total', m.accounts.state, c.total, `collection ${m.accounts.runId}`], ['ACCOUNTS', 'active', m.accounts.state, c.active, ''], ['ACCOUNTS', 'inactive_state', m.accounts.state, c.inactive, 'state reported by Jira, not unused'], ['ACCOUNTS', 'atlassian_inactive_state', m.accounts.state, m.candidates.find((x) => x.id === 'INACTIVE_STATE_ACCOUNTS')?.count ?? null, '']); }
  else rows.push(['ACCOUNTS', 'total', 'NOT_AVAILABLE', null, 'no committed collection']);
  rows.push(['LICENCE', 'coverage', m.licence.state, null, COV_TEXT[m.licence.state]]);
  for (const r of m.licence.roles) rows.push(['ROLE', r.name, 'OBSERVED', r.usersCounted, r.unlimited ? 'seats unlimited' : r.seats === null ? 'seats not stated' : `seats ${r.seats}; unassigned ${r.unassignedSeats ?? 'unknown'}`]);
  rows.push(['GROUPS', 'member_counts', m.groups.state, m.groups.groupsRead, m.groups.zeroMember === null ? COV_TEXT[m.groups.state] : `${m.groups.zeroMember} with no members`]);
  for (const c of m.candidates) rows.push(['CANDIDATE', c.id, c.countBasis, c.count, c.why]);
  if (m.range) rows.push(['COST_MODEL', `${m.range.currency}_per_${m.range.period.toLowerCase()}_from`, POTENTIAL_LABEL, m.range.from, 'nothing is verified'], ['COST_MODEL', `${m.range.currency}_per_${m.range.period.toLowerCase()}_to`, m.range.to === null ? 'UNKNOWN' : POTENTIAL_LABEL, m.range.to, m.range.toReason ?? 'price entered by the administrator times included candidates'], ...m.assumptions.map((t, n): Array<string | number | null> => ['ASSUMPTION', String(n + 1), 'STATED', null, t]));
  if (m.realised) {
    const r = m.realised, d = r.delta;
    rows.push(['REALISED', 'before_run', r.before.found ? r.before.coverage : 'NOT_FOUND', r.before.runId, r.before.collectedAtUtc ?? 'not among the newest committed collections'], ['REALISED', 'after_run', r.after.found ? r.after.coverage : 'NOT_FOUND', r.after.runId, r.after.collectedAtUtc ?? 'not among the newest committed collections']);
    if (d === null) rows.push(['REALISED', 'change', 'UNKNOWN', null, r.unknownReasons.join('; ')]);
    else { const dir = (n: number): string => (n < 0 ? 'DECREASE' : n > 0 ? 'INCREASE' : 'NO_CHANGE'); // magnitude plus a word: a signed cell would be neutralised as a formula character
      rows.push(['REALISED', 'active_atlassian_change_abs', 'OBSERVED_DELTA', Math.abs(d.activeAtlassian), `${dir(d.activeAtlassian)} after minus before; account state reported by Jira, not billed seats`], ['REALISED', 'active_change_abs', 'OBSERVED_DELTA', Math.abs(d.active), dir(d.active)], ['REALISED', 'inactive_state_change_abs', 'OBSERVED_DELTA', Math.abs(d.inactiveState), `${dir(d.inactiveState)}; state reported by Jira, not unused`], ['REALISED', 'total_change_abs', 'OBSERVED_DELTA', Math.abs(d.total), dir(d.total)]); }
    rows.push(r.figure ? ['REALISED_FIGURE', `${r.figure.currency}_per_${r.figure.period.toLowerCase()}`, REALISED_LABEL, r.figure.amount, r.figure.basis] : ['REALISED_FIGURE', 'currency_figure', 'NOT_AVAILABLE', null, r.figureReason ?? '']);
    for (const t of r.limits) rows.push(['REALISED_LIMIT', 'limit', 'UNKNOWN', null, t]);
  }
  for (const u of m.unknown) rows.push(['NOT_READ', u.datum, 'UNKNOWN', null, u.reason]);
  const CLS: Readonly<Record<string, string>> = { NOTICE: 'NOTICE', ACCOUNTS: 'OBSERVED', LICENCE: 'OBSERVED', ROLE: 'OBSERVED', GROUPS: 'OBSERVED', CANDIDATE: 'OBSERVED', REQUEST: 'OWNER_ENTERED', REALISED: 'OBSERVED_DELTA', REALISED_FIGURE: 'OWNER_PRICED_DELTA_UNVERIFIED', REALISED_LIMIT: 'NOTICE', COST_MODEL: 'POTENTIAL_UNVERIFIED', ASSUMPTION: 'POTENTIAL_UNVERIFIED', NOT_READ: 'NOT_READ' };
  return rows.map((r, n) => (n === 0 ? r : [...r, CLS[String(r[0])] ?? 'NOTICE']).map(csvCell).join(',')).join('\r\n') + '\r\n';
}
