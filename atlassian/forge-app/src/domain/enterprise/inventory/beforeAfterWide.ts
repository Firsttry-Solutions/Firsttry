/**
 * Wider before/after report (R77 D09). Pure. Composes the SECTIONS of one comparison of two stored versions, each with an honest evidence state:
 *   OBSERVED    both sides were read completely and compared by the existing engine (inventory diff / computeDrift)
 *   INCOMPLETE  a side was not complete or comparable; nothing is inferred
 *   UNAVAILABLE no evidence of this kind is stored for the two versions (never "no change")
 *   UNSUPPORTED the app cannot observe this kind of change at all
 *   INFERRED    derived from observed items by a stated rule (never used for who/when)
 * No person is named; no cause is claimed.
 */
import type { InventoryDiff } from './inventory';
import type { DriftResult } from '../drift/driftEngine';

export const WIDE_STATES = ['OBSERVED', 'INFERRED', 'INCOMPLETE', 'UNAVAILABLE', 'UNSUPPORTED'] as const;
export type WideState = typeof WIDE_STATES[number];
export interface WideSection { readonly id: 'CONFIGURATION' | 'PERMISSIONS_AND_ACCESS' | 'RISK_DIRECTION' | 'REMEDIATION_OUTCOMES' | 'RECOVERY_OUTCOMES' | 'LICENCE' | 'DEPENDENCY_EFFECTS'; readonly state: WideState; readonly summary: string; readonly counts: { readonly [k: string]: number } | null; readonly reasons: readonly string[] }
export interface WideInput { readonly diff: InventoryDiff; readonly accessDrift: DriftResult | null; readonly accessEvidence: 'NO_RUN_LINK' | 'RUN_NOT_READABLE' | 'READ' }

const SECS = ['fields', 'trashedFields', 'groupCatalogue', 'issueTypes', 'schemes'] as const;
export function wideBeforeAfter(i: WideInput): WideSection[] {
  const out: WideSection[] = [];
  const d = i.diff; let compared = 0, n = 0; const why: string[] = [];
  for (const k of SECS) { const s = d[k] as { status: string; added?: unknown[]; removed?: unknown[]; changed?: unknown[]; reason?: string }; if (s.status === 'COMPARED') { compared++; n += (s.added?.length ?? 0) + (s.removed?.length ?? 0) + (s.changed?.length ?? 0); } else why.push(`${k}:${s.reason}`); }
  out.push({ id: 'CONFIGURATION', state: compared === 0 ? 'INCOMPLETE' : why.length > 0 ? 'INCOMPLETE' : 'OBSERVED', summary: compared === 0 ? 'No configuration section could be compared.' : `${n} difference(s) in ${compared} of ${SECS.length} compared section(s)${why.length > 0 ? '; the others are not comparable and no change is inferred for them' : ''}.`, counts: compared === 0 ? null : { differences: n, sectionsCompared: compared, sectionsNotComparable: why.length }, reasons: why });
  const ad = i.accessDrift;
  if (i.accessEvidence !== 'READ' || ad === null) {
    const r = i.accessEvidence === 'NO_RUN_LINK' ? 'ONE_OR_BOTH_VERSIONS_HAVE_NO_COMMITTED_RUN_LINK' : 'STORED_RUN_NOT_READABLE';
    out.push({ id: 'PERMISSIONS_AND_ACCESS', state: 'UNAVAILABLE', summary: 'Permission and access evidence is not stored for these two versions; this is not "no change".', counts: null, reasons: [r] });
    out.push({ id: 'RISK_DIRECTION', state: 'UNAVAILABLE', summary: 'Direction of access change cannot be stated without access evidence on both sides.', counts: null, reasons: [r] });
  } else if (ad.status !== 'COMPARED') {
    const r = ad.notices.slice(0, 8).map((x) => `${x.category}:${x.code}`);
    out.push({ id: 'PERMISSIONS_AND_ACCESS', state: 'INCOMPLETE', summary: 'The two stored runs are not comparable; nothing is inferred.', counts: null, reasons: r });
    out.push({ id: 'RISK_DIRECTION', state: 'INCOMPLETE', summary: 'Not comparable.', counts: null, reasons: r });
  } else {
    const lim = [...ad.limitations.slice(0, 4), ...(ad.itemsTruncated ? [`${ad.omittedItems} further difference(s) omitted by the engine item cap`] : [])];
    out.push({ id: 'PERMISSIONS_AND_ACCESS', state: ad.itemsTruncated || ad.notices.length > 0 ? 'INCOMPLETE' : 'OBSERVED', summary: `${ad.summary.added} added, ${ad.summary.removed} removed, ${ad.summary.changed} changed (existing drift engine, ${ad.driftHash.slice(0, 12)}).`, counts: { added: ad.summary.added, removed: ad.summary.removed, changed: ad.summary.changed }, reasons: [...ad.notices.slice(0, 4).map((x) => `${x.category}:${x.code}`), ...lim] });
    out.push({ id: 'RISK_DIRECTION', state: 'INFERRED', summary: `${ad.summary.widened} change(s) widened exposure and ${ad.summary.narrowed} narrowed it, by the drift engine's direction rule.`, counts: { widened: ad.summary.widened, narrowed: ad.summary.narrowed }, reasons: ['DIRECTION_IS_A_RULE_OVER_OBSERVED_ITEMS_NOT_A_RISK_VERDICT'] });
  }
  out.push({ id: 'REMEDIATION_OUTCOMES', state: 'UNAVAILABLE', summary: 'Remediation outcomes are recorded in the remediation ledger, not in inventory versions; they are not joined here, so none is claimed.', counts: null, reasons: ['NOT_STORED_WITH_THESE_VERSIONS'] });
  out.push({ id: 'RECOVERY_OUTCOMES', state: 'UNAVAILABLE', summary: 'Recovery and restore results are stored in their own records and are not joined to these versions.', counts: null, reasons: ['NOT_STORED_WITH_THESE_VERSIONS'] });
  out.push({ id: 'LICENCE', state: d.accounts.status === 'COMPARED' ? 'OBSERVED' : 'INCOMPLETE', summary: d.accounts.status === 'COMPARED' ? `Accounts total ${d.accounts.delta.total >= 0 ? '+' : ''}${d.accounts.delta.total}, active ${d.accounts.delta.active >= 0 ? '+' : ''}${d.accounts.delta.active}; licence cost is not derived.` : 'Account counts are not comparable.', counts: d.accounts.status === 'COMPARED' ? { ...d.accounts.delta } : null, reasons: d.accounts.status === 'COMPARED' ? [] : [d.accounts.reason] });
  out.push({ id: 'DEPENDENCY_EFFECTS', state: 'UNSUPPORTED', summary: 'Which objects depend on a changed item is answered by the dependency review for a named item; a whole-comparison effect is not computed.', counts: null, reasons: ['USE_ft_getDependencyImpact_v1_FOR_A_NAMED_ITEM'] });
  return out;
}
export const wideText = (s: readonly WideSection[]): string[] => ['', 'Wider view (each line states its evidence state):', ...s.map((x) => `  [${x.state}] ${x.id}: ${x.summary}${x.reasons.length ? ` (${x.reasons.slice(0, 4).join('; ')})` : ''}`)];
