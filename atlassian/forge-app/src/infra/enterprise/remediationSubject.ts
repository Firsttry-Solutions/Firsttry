/**
 * R76: the finding-scope subject of a review item (moved out of the resolver module so the scheduled pump can reach it without reaching the viewer-authority Jira reader). Stored item evidence only.
 */
import type { CampaignRecordReader } from './decisionPorts';
import { createReviewItemPort, loadItemRecord } from './decisionPorts';
import { itemPayloadOf } from '../../domain/enterprise/campaigns/payloads';
import { ledgerKey, scopedSubjectKey } from '../../domain/enterprise/remediationDiscovery';

const WITHHELD = /^\[label withheld/;
/** Stable resource scope of a finding (item type + permission + affected resource names), from the stored item evidence; null when the item record is unreadable. */
export async function findingScopeOf(campaigns: CampaignRecordReader, reviewItemId: string): Promise<string | null> {
  const rec = await loadItemRecord(campaigns, reviewItemId); if (!rec) return null; const ip = itemPayloadOf(rec); const sup = ip.evidenceSupport as { [k: string]: unknown };
  return `${ip.itemType}:${typeof sup.permission === 'string' ? sup.permission : ''}:${resourceTermsOf(sup).map((t) => t.toLowerCase()).sort().join('|')}`;
}
/** The authoritative remediation state (subject) of a review item, for readers outside the service (the evidence-pack history reader). Same derivation as the service. */
export function remediationSubjectOf(campaigns: CampaignRecordReader): (reviewItemId: string) => Promise<{ subjectId: string; key: string }> {
  const items = createReviewItemPort(campaigns);
  return async (id) => {
    const item = await items.getReviewItem(id); const sc = item ? await findingScopeOf(campaigns, id) : null;
    if (!item || sc === null) return { subjectId: id, key: ledgerKey(id) };
    return scopedSubjectKey(item, sc);
  };
}

/** Names of the affected resources the item concerns (group, role, via), from the stored item evidence: never withheld labels, never user identifiers. */
export function resourceTermsOf(support: { [k: string]: unknown }): string[] {
  const out: string[] = [];
  const add = (v: unknown): void => { if (typeof v === 'string' && !WITHHELD.test(v)) out.push(v.replace(/^(role|scheme|group):/i, '')); };
  for (const k of ['groupLabel', 'roleLabel', 'via', 'schemeName', 'permissionSchemeId', 'permissionSchemeName']) add(support[k]);
  for (const k of ['actorGroupLabels', 'groupLabels']) { const a = support[k]; if (Array.isArray(a)) a.slice(0, 5).forEach(add); }
  return out;
}

