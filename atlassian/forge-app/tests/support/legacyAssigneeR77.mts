/** R77 DECPORT test support: rewrites review items whose assignee is a keyed commitment into the exact pre-R76F stored form (plain ACTOR pseudonym inside the hashed payload). Tests only. */
import { createGovernanceRecord, validateGovernanceRecord, type GovernanceRecord } from '../../src/domain/enterprise/governanceRecord';
import { campaignPayloadValidators } from '../../src/domain/enterprise/campaigns/payloads';
import { recordKey, lineageHeadKey } from '../../src/domain/enterprise/storageKeys';
import { canonicalJson } from '../../src/domain/enterprise/canonical';

type Kv = { get(k: string): Promise<unknown>; set(k: string, v: unknown, o?: any): Promise<void>; delete(k: string): Promise<void>; list(p: string, c: string | null, l: number): Promise<{ keys: string[]; nextCursor: string | null }> };
export async function legacyizeAssignedItems(kv: Kv, linkOf: (recordId: string) => Promise<unknown | null>): Promise<number> {
  const headPrefix = lineageHeadKey('REVIEW_ITEM', 'rvw_' + '0'.repeat(32)).replace(/rvw_0+$/, '');
  const heads: string[] = []; let cursor: string | null = null;
  do { const pg = await kv.list(headPrefix, cursor, 100); heads.push(...pg.keys); cursor = pg.nextCursor; } while (cursor);
  let converted = 0;
  for (const hk of heads) {
    const head = JSON.parse(await kv.get(hk) as string);
    const read = async (id: string): Promise<GovernanceRecord> => { const v = validateGovernanceRecord(JSON.parse(await kv.get(recordKey('REVIEW_ITEM', id)) as string), { payloadValidators: campaignPayloadValidators }); if (!v.ok) throw new Error('legacy: unreadable'); return v.value; };
    const chain: GovernanceRecord[] = []; let cur: GovernanceRecord | null = await read(head.recordId);
    while (cur) { chain.unshift(cur); cur = cur.supersedes ? await read(cur.supersedes.recordId) : null; }
    if (!chain.some((r) => (r.payload as any).assignment?.assignee?.kind === 'ACTOR_COMMITTED')) continue;
    let prev: { recordId: string; contentHash: string } | null = null; let last!: GovernanceRecord; const links: string[] = [];
    for (const rec of chain) {
      const p: any = { ...rec.payload };
      if (p.assignment?.assignee?.kind === 'ACTOR_COMMITTED') {
        const link: any = await linkOf(rec.recordId); if (!link?.actorRef) throw new Error('legacy: no link for ' + rec.recordId);
        p.assignment = { ...p.assignment, assignee: { kind: 'ACTOR', ref: link.actorRef } }; converted++; links.push(`ft:gov:v1:actlink:${rec.recordId}.assignee`);
      }
      const b = createGovernanceRecord({ kind: 'REVIEW_ITEM', idempotencyKey: rec.idempotencyKey, createdAtUtc: rec.createdAtUtc, actor: rec.actor, payload: p, ...(prev ? { supersedes: prev } : {}) }, { payloadValidators: campaignPayloadValidators });
      if (!b.ok) throw new Error('legacy: ' + b.errors.join(','));
      await kv.set(recordKey('REVIEW_ITEM', b.value.recordId), canonicalJson(b.value)); prev = { recordId: b.value.recordId, contentHash: b.value.contentHash }; last = b.value;
    }
    await kv.set(hk, canonicalJson({ ...head, recordId: last.recordId, contentHash: last.contentHash }));
    for (const k of links) await kv.delete(k);   // the converted revisions no longer exist as v2: their slot links are orphans of the pre-R76F form, which had none
  }
  return converted;
}
