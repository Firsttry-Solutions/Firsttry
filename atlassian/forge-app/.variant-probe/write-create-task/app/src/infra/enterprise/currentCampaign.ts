/** The CURRENT campaign: the newest-evidence ACTIVE (else CLOSING) campaign. Storage reads only (at most 2 listing pages of 50). Shared by the remediation list and the health queue (R77 B5); behaviour unchanged. */
import { CAMPAIGN_HEAD_PREFIX } from '../../domain/enterprise/campaigns/service';
import { campaignPayloadOf } from '../../domain/enterprise/campaigns/payloads';
import { loadCampaignRecord, type CampaignRecordReader } from './decisionPorts';

export async function currentCampaign(campaigns: CampaignRecordReader) {
  let best: { rank: number; at: string; payload: ReturnType<typeof campaignPayloadOf> } | null = null; let cursor: string | null = null;
  for (let n = 0; n < 2; n++) {
    const page = await campaigns.listKeys(CAMPAIGN_HEAD_PREFIX, cursor, 50);
    for (const k of page.keys) {
      const rec = await loadCampaignRecord(campaigns, k.slice(k.lastIndexOf(':') + 1)); if (!rec) continue;
      const pl = campaignPayloadOf(rec); const rank = pl.status === 'ACTIVE' ? 2 : pl.status === 'CLOSING' ? 1 : 0; if (rank === 0) continue;
      if (!best || rank > best.rank || (rank === best.rank && pl.evidence.collectedAtUtc > best.at)) best = { rank, at: pl.evidence.collectedAtUtc, payload: pl };
    }
    if (page.next === null) break; cursor = page.next;
  }
  return best?.payload ?? null;
}
