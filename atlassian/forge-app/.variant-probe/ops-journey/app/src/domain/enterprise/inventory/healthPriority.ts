/**
 * R77 B5: the campaign priority index read into the health queue ORDERING. PURE. Documented deterministic rule (disclosed to the customer as `orderingBasis`):
 *   1. The queue is ordered by priority P1, P2, P3; ties keep rule order (evidence gaps, access findings, campaign priority, configuration, accounts, inventory).
 *   2. Campaign items are banded by the stored severity of REVIEWABLE items of the current campaign: CRITICAL and HIGH -> P1; MEDIUM and an UNKNOWN severity (never read as INFO) -> P2; LOW and INFO -> P3.
 *   3. Within the campaign, the highest stored exposure rank present in a band is stated (an ordering hint, not a risk claim). Counts only; no score, no item names.
 * Decision state (already reviewed or not) is NOT in the index and is not read here: the counts are reviewable items of the campaign, not "open" items. Any state other than a verified, sealed index is stated, never guessed.
 */
import { isSeverity } from '../severity';
import type { ListIndexEntry } from '../remediationDiscovery/types';
import type { HealthItem, Priority } from './health';

export type PriorityReadStatus = 'OK' | 'NO_CAMPAIGN' | 'NOT_SEALED' | 'READ_ERROR' | 'RATE_LIMITED' | 'NOT_READ';
export interface CampaignPrioritySummary {
  readonly status: PriorityReadStatus; readonly campaignKey: string | null; readonly truncated: boolean;
  readonly itemCount: number; readonly reviewableCount: number; readonly bands: { readonly P1: number; readonly P2: number; readonly P3: number }; readonly unknownSeverity: number; readonly topExposure: number;
}
export const ORDERING_BASIS = 'Fixed rule, no score: priority P1 then P2 then P3; equal priorities keep rule order (evidence gaps, access findings, campaign priority, configuration, accounts, inventory). Campaign items are banded by the stored severity of the reviewable items of the current campaign (CRITICAL and HIGH = P1, MEDIUM or unknown severity = P2, LOW and INFO = P3), from the sealed priority index. Whether an item was already reviewed is not read here.';
const BAND: Readonly<Record<string, Priority>> = Object.freeze({ CRITICAL: 'P1', HIGH: 'P1', MEDIUM: 'P2', LOW: 'P3', INFO: 'P3' });

export function summariseCampaignPriority(status: PriorityReadStatus, campaignKey: string | null, itemCount: number, entries: readonly ListIndexEntry[], truncated = false): CampaignPrioritySummary {
  const bands = { P1: 0, P2: 0, P3: 0 }; let unknownSeverity = 0, topExposure = 0, reviewable = 0;
  for (const e of entries) {
    if (!e.reviewable) continue; reviewable++;
    const sev: string = e.severity; const known = isSeverity(sev); const b: Priority = known ? (BAND[sev] ?? 'P2') : 'P2';
    if (!known) unknownSeverity++;
    bands[b]++; if (Number.isInteger(e.exposure) && e.exposure > topExposure) topExposure = e.exposure;
  }
  return { status, campaignKey, truncated, itemCount, reviewableCount: reviewable, bands, unknownSeverity, topExposure };
}

/** Queue items of the campaign priority index, in rule order (the queue's stable sort then orders them by priority). */
export function campaignPriorityItems(c: CampaignPrioritySummary | null | undefined): HealthItem[] {
  if (!c || c.status === 'NOT_READ' || c.status === 'NO_CAMPAIGN') return [];
  if (c.status !== 'OK') return [{ priority: 'P3', category: 'ACCESS', basis: 'UNKNOWN', title: 'Campaign priority is not available', why: c.status === 'NOT_SEALED' ? `The priority index of the current campaign is not sealed${c.truncated ? ' (the campaign is larger than the read limit)' : ''}, so it is not used for ordering.` : c.status === 'RATE_LIMITED' ? 'Storage was busy; the campaign priority could not be read this time.' : 'The campaign priority could not be read.', nextStep: 'Open the remediation list, which orders the campaign from its item records.' }];
  const out: HealthItem[] = [];
  const text: Record<Priority, string> = { P1: 'critical or high', P2: 'medium or unknown', P3: 'low or informational' };
  for (const p of ['P1', 'P2', 'P3'] as const) if (c.bands[p] > 0) out.push({ priority: p, category: 'ACCESS', basis: 'OBSERVED', title: `${c.bands[p]} reviewable campaign item(s) with ${text[p]} stored severity`, why: `Current campaign${c.campaignKey ? ` ${c.campaignKey}` : ''}, from its sealed priority index${c.truncated ? ' (first 1000 items)' : ''}. Highest exposure rank in the campaign: ${c.topExposure} (ordering hint, not a risk claim).${p === 'P2' && c.unknownSeverity > 0 ? ` ${c.unknownSeverity} item(s) have an unknown severity and are never treated as informational.` : ''}`, nextStep: 'Open the remediation list; it shows each item with its severity and reason.' });
  return out;
}
