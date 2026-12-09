/**
 * R77 FPRINT test support. The product NEVER writes legacy v1 campaign records any more (pseudonyms hashed into the record, UNKEYED creation fingerprint).
 * Legacy-read and migration tests still need such stored records, so this helper converts v2 records written by the real (keyed) service into the exact v1 shape
 * a pre-R76F installation stored. It lives in tests only: no production code path can produce these records.
 */
import { createGovernanceRecord, validateGovernanceRecord, type GovernanceRecord } from '../../src/domain/enterprise/governanceRecord';
import { campaignPayloadValidators, creationFingerprintOf } from '../../src/domain/enterprise/campaigns/payloads';
import { recordKey, lineageHeadKey } from '../../src/domain/enterprise/storageKeys';
import { canonicalJson } from '../../src/domain/enterprise/canonical';
import type { CampaignKvDouble } from '../__mocks__/campaign-kv';

const read = (kv: CampaignKvDouble, kind: 'CAMPAIGN' | 'REVIEW_ITEM', id: string): GovernanceRecord => {
  const v = validateGovernanceRecord(JSON.parse(kv.kv.get(recordKey(kind, id)) as string), { payloadValidators: campaignPayloadValidators });
  if (!v.ok) throw new Error('legacyV1: unreadable ' + id); return v.value;
};
/** Rewrites the (single-version) campaign record of `campaignId` into legacy v1 with the given approver pseudonyms. Call right after creation, before any transition. */
export function toLegacyCampaign(kv: CampaignKvDouble, campaignId: string, approvers: readonly string[]): GovernanceRecord {
  const head = JSON.parse(kv.kv.get(lineageHeadKey('CAMPAIGN', campaignId)) as string);
  const rec = read(kv, 'CAMPAIGN', head.recordId); const p: any = { ...rec.payload };
  delete p.attrVersion; delete p.approverSlots; p.approvers = [...approvers].sort();
  p.creationFingerprint = creationFingerprintOf({ campaignKey: p.campaignKey, revision: p.revision, rebasedFrom: p.rebasedFrom, template: p.template, evidence: p.evidence, scope: p.scope, period: p.period, series: p.series, approvers: p.approvers, itemSetHash: p.scopeResolution.itemSetHash });
  const b = createGovernanceRecord({ kind: 'CAMPAIGN', idempotencyKey: rec.idempotencyKey, createdAtUtc: rec.createdAtUtc, actor: rec.actor, payload: p }, { payloadValidators: campaignPayloadValidators });
  if (!b.ok) throw new Error('legacyV1: ' + b.errors.join(','));
  kv.kv.set(recordKey('CAMPAIGN', b.value.recordId), canonicalJson(b.value));
  kv.kv.set(lineageHeadKey('CAMPAIGN', campaignId), canonicalJson({ ...head, recordId: b.value.recordId, contentHash: b.value.contentHash }));
  return b.value;
}

/** Rewrites every revision of one review item whose assignee is a keyed commitment into the legacy plain ACTOR form, in order (`refs[i]` = the i-th named assignee). */
export function toLegacyItem(kv: CampaignKvDouble, itemId: string, refs: readonly string[]): GovernanceRecord {
  const head = JSON.parse(kv.kv.get(lineageHeadKey('REVIEW_ITEM', itemId)) as string);
  const chain: GovernanceRecord[] = []; let cur: GovernanceRecord | null = read(kv, 'REVIEW_ITEM', head.recordId);
  while (cur) { chain.unshift(cur); cur = cur.supersedes ? read(kv, 'REVIEW_ITEM', cur.supersedes.recordId) : null; }
  let prev: { recordId: string; contentHash: string } | null = null; let n = 0; let last!: GovernanceRecord;
  for (const rec of chain) {
    const p: any = { ...rec.payload };
    if (p.assignment && p.assignment.assignee?.kind === 'ACTOR_COMMITTED') p.assignment = { ...p.assignment, assignee: { kind: 'ACTOR', ref: refs[n++] } };
    const b = createGovernanceRecord({ kind: 'REVIEW_ITEM', idempotencyKey: rec.idempotencyKey, createdAtUtc: rec.createdAtUtc, actor: rec.actor, payload: p, ...(prev ? { supersedes: prev } : {}) }, { payloadValidators: campaignPayloadValidators });
    if (!b.ok) throw new Error('legacyV1: ' + b.errors.join(','));
    kv.kv.set(recordKey('REVIEW_ITEM', b.value.recordId), canonicalJson(b.value)); prev = { recordId: b.value.recordId, contentHash: b.value.contentHash }; last = b.value;
  }
  kv.kv.set(lineageHeadKey('REVIEW_ITEM', itemId), canonicalJson({ ...head, recordId: last.recordId, contentHash: last.contentHash }));
  return last;
}

/**
 * Async variant for composed worlds (real resolver registry over a KvStore): rewrites every review-item revision whose assignee is a keyed commitment into the legacy
 * plain-ACTOR form, resolving the pseudonym from the (sealed) slot link of that revision. Test-only: it simulates a pre-R76F stored item for suites that exercise the
 * decision ports, which (FPRINT finding F-DEC) do not yet resolve ACTOR_COMMITTED.
 */
export async function legacyizeAssignedItems(kv: { get(k: string): Promise<unknown>; set(k: string, v: unknown, o?: any): Promise<void>; delete(k: string): Promise<void>; list(p: string, c: string | null, l: number): Promise<{ keys: string[]; nextCursor: string | null }> },
  linkOf: (recordId: string) => Promise<unknown | null>): Promise<number> {
  const headPrefix = lineageHeadKey('REVIEW_ITEM', 'rvw_' + '0'.repeat(32)).replace(/rvw_0+$/, '');
  const heads: string[] = []; let cursor: string | null = null;
  do { const pg = await kv.list(headPrefix, cursor, 100); heads.push(...pg.keys); cursor = pg.nextCursor; } while (cursor);
  let converted = 0;
  for (const hk of heads) {
    const head = JSON.parse(await kv.get(hk) as string);
    const read = async (id: string): Promise<GovernanceRecord> => { const v = validateGovernanceRecord(JSON.parse(await kv.get(recordKey('REVIEW_ITEM', id)) as string), { payloadValidators: campaignPayloadValidators }); if (!v.ok) throw new Error('legacyV1: unreadable'); return v.value; };
    const chain: GovernanceRecord[] = []; let cur: GovernanceRecord | null = await read(head.recordId);
    while (cur) { chain.unshift(cur); cur = cur.supersedes ? await read(cur.supersedes.recordId) : null; }
    if (!chain.some((r) => (r.payload as any).assignment?.assignee?.kind === 'ACTOR_COMMITTED')) continue;
    let prev: { recordId: string; contentHash: string } | null = null; let last!: GovernanceRecord; const links: string[] = [];
    for (const rec of chain) {
      const p: any = { ...rec.payload };
      if (p.assignment?.assignee?.kind === 'ACTOR_COMMITTED') {
        const link: any = await linkOf(rec.recordId); if (!link?.actorRef) throw new Error('legacyV1: no link for ' + rec.recordId);
        p.assignment = { ...p.assignment, assignee: { kind: 'ACTOR', ref: link.actorRef } }; converted++; links.push(`ft:gov:v1:actlink:${rec.recordId}.assignee`);
      }
      const b = createGovernanceRecord({ kind: 'REVIEW_ITEM', idempotencyKey: rec.idempotencyKey, createdAtUtc: rec.createdAtUtc, actor: rec.actor, payload: p, ...(prev ? { supersedes: prev } : {}) }, { payloadValidators: campaignPayloadValidators });
      if (!b.ok) throw new Error('legacyV1: ' + b.errors.join(','));
      await kv.set(recordKey('REVIEW_ITEM', b.value.recordId), canonicalJson(b.value)); prev = { recordId: b.value.recordId, contentHash: b.value.contentHash }; last = b.value;
    }
    await kv.set(hk, canonicalJson({ ...head, recordId: last.recordId, contentHash: last.contentHash }));
    for (const k of links) await kv.delete(k);   // the converted revisions no longer exist as v2: drop their now-orphaned slot links
  }
  return converted;
}
