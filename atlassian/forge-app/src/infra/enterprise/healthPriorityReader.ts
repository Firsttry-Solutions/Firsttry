/**
 * R77 B5: read-only summary of the CURRENT campaign's sealed priority index for the health queue. Uses the index ONLY when its manifest is valid for the campaign, item set and item count and every shard verifies; any
 * other state is reported as such (no partial index, no fallback to item records here: bounded, default-safe). At most 1 manifest read and ceil(n/25) <= 40 shard reads for n <= 1000 items, plus the campaign selection reads.
 */
import { isRateLimited } from '../../domain/enterprise/kvPort';
import { parseManifest, parseShard, priorityManifestKey, priorityShardKey, PRIORITY_SHARD_SIZE } from '../../domain/enterprise/campaigns/priorityIndex';
import { summariseCampaignPriority, type CampaignPrioritySummary } from '../../domain/enterprise/inventory/healthPriority';
import type { CampaignRecordReader } from './decisionPorts';
import { currentCampaign } from './currentCampaign';

export const PRIORITY_READ_MAX_ITEMS = 1000;
const FANOUT = 10;
export async function readCampaignPriority(campaigns: CampaignRecordReader | undefined): Promise<CampaignPrioritySummary> {
  if (!campaigns) return { status: 'NOT_READ', campaignKey: null, truncated: false, reviewableCount: 0, bands: { P1: 0, P2: 0, P3: 0 }, unknownSeverity: 0, topExposure: 0, itemCount: 0 };
  try {
    const c = await currentCampaign(campaigns);
    if (!c) return summariseCampaignPriority('NO_CAMPAIGN', null, 0, []);
    const all = c.itemRecordIds; const ids = all.slice(0, PRIORITY_READ_MAX_ITEMS); const truncated = all.length > PRIORITY_READ_MAX_ITEMS;
    if (truncated || parseManifest(await campaigns.get(priorityManifestKey(c.rootRecordId)), c.rootRecordId, c.scopeResolution.itemSetHash, ids.length) === null) return summariseCampaignPriority('NOT_SEALED', c.campaignKey, all.length, [], truncated);
    const chunks = Math.ceil(ids.length / PRIORITY_SHARD_SIZE); const entries = [];
    for (let k = 0; k < chunks; k += FANOUT) {
      const part = await Promise.all(Array.from({ length: Math.min(FANOUT, chunks - k) }, async (_, o) => { const ch = k + o; const want = ids.slice(ch * PRIORITY_SHARD_SIZE, (ch + 1) * PRIORITY_SHARD_SIZE); return parseShard(await campaigns.get(priorityShardKey(c.rootRecordId, ch)), c.rootRecordId, c.scopeResolution.itemSetHash, ch, want); }));
      for (const p of part) { if (!p) return summariseCampaignPriority('NOT_SEALED', c.campaignKey, all.length, []); entries.push(...p); }
    }
    return summariseCampaignPriority('OK', c.campaignKey, all.length, entries);
  } catch (e) {
    return { ...summariseCampaignPriority('READ_ERROR', null, 0, []), status: isRateLimited(e) ? 'RATE_LIMITED' : 'READ_ERROR' };
  }
}
