/**
 * R76: production `hasCorrectiveLink` port of the machine-observed verification step. READ-ONLY over the stored remediation link ledger (rdl: cell of the finding scope); no Jira call, no write.
 * A confirmed corrective link is a non-retired EXPLICIT or HUMAN_CONFIRMED link (a suggested, unconfirmed AUTO_STRONG link is not a plan). Unreadable/invalid ledger = no link (safe side).
 */
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import type { LinkLedger } from '../../domain/enterprise/remediationDiscovery/types';

export function createCorrectiveLinkPort(p: { governance: GovernanceStore; subjectKeyOf: (reviewItemId: string) => Promise<{ key: string }> }): (reviewItemId: string) => Promise<boolean> {
  return async (reviewItemId) => {
    const { key } = await p.subjectKeyOf(reviewItemId);
    const cell = await p.governance.get(key); if (!cell) return false;
    let l: LinkLedger; try { l = JSON.parse(cell.value) as LinkLedger; } catch { return false; }
    return l && l.v === 1 && Array.isArray(l.links) && l.links.some((x) => !x.retired && (x.source === 'EXPLICIT' || x.source === 'HUMAN_CONFIRMED'));
  };
}
