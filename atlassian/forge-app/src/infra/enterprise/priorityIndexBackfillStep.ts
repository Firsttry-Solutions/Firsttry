/**
 * R76c pump step P (SYSTEM_BACKFILL_PRIORITY_INDEX; FREE_FLOOR: it only derives a cache of ordering facts from item records that already exist: no Jira, no collection, no viewer data, no actor).
 * Campaigns created before the priority index existed (or whose shards were lost, damaged or never completed) are brought to a VERIFIED-COMPLETE index so the remediation list reads about
 * one record per 25 items instead of two per item.
 *
 *  - BOUNDED per invocation: one page of PAGE campaigns from a persisted cursor, at most BUILDS shard rebuilds (25 item records each) and READS shard verification reads over the whole run.
 *  - RESUMABLE: the cursor (page-start cursor + number of campaigns already finished inside the page) is written only after the work it covers. A crash at any point repeats idempotent work: shards are
 *    deterministic, an existing valid shard is read and left alone, the manifest is written LAST. A campaign larger than the budget continues at the same cursor in the next run.
 *  - READ-ONLY on every evidence and item record; only the index family (`cpx:`) and the step's own cursor cell are written. Integrity hashes of records are never touched (the index hash is its own).
 *  - REPAIR: a missing, corrupt, other-campaign or other-item-set shard is rebuilt from the item records (never trusted); a damaged manifest is rewritten after every shard verifies again.
 *  - READERS never see a partial index: the list uses the index only when the manifest is valid (reconcileCampaignIndex in domain/campaigns/priorityIndex.ts), otherwise the item records.
 *  - DELETION: nothing is read or written while a deletion is in progress, the state is asked again immediately before EVERY write, and a missing deletion port skips the step (fail closed). A campaign
 *    that no longer exists is not visited, so nothing is recreated for it.
 *  - QUOTA: a platform rate limit stops the run at the current position (reported, resumable); any other storage failure is reported FAILED at the end of the run, never swallowed.
 *  - FAIRNESS: the cursor passes every campaign once per lap; a campaign that cannot be completed (a missing item record) is reported and passed, not retried in a loop. A lap that did nothing
 *    puts the step to REST for 24 hours (idle cost: one cursor read per pump).
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { isRateLimited } from '../../domain/enterprise/kvPort';
import type { Clock } from '../../domain/enterprise/sharedContracts';
import type { GovernanceStore } from '../../domain/enterprise/decisions/ports';
import { lineageHeadKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { CAMPAIGN_HEAD_PREFIX } from '../../domain/enterprise/campaigns/service';
import { campaignPayloadOf, itemPayloadOf } from '../../domain/enterprise/campaigns/payloads';
import { priorityEntryOf, reconcileCampaignIndex, type ReconcileBudget } from '../../domain/enterprise/campaigns/priorityIndex';
import { loadCampaignRecord, loadItemRecord, type CampaignRecordReader } from './decisionPorts';
import { isAlreadyExists } from '../kvlock';
import type { StepBody } from './systemGovernanceSteps';

export const BACKFILL_LIMITS = Object.freeze({ PAGE: 10, BUILDS: 8, READS: 80, REST_MS: 86_400_000 });
const cursorKey = lineageHeadKey('REMEDIATION', 'idx-backfill-cursor');
const CAMPAIGN_ID = /^cmp_[0-9a-f]{32}$/;
interface Cursor { v: 1; cursor: string | null; skip: number; dirty: boolean; restUntilMs: number | null }
const fresh = (): Cursor => ({ v: 1, cursor: null, skip: 0, dirty: false, restUntilMs: null });
function parseCursor(text: string | undefined): Cursor {
  if (text === undefined) return fresh();
  const o = JSON.parse(text) as Partial<Cursor>;   // a damaged cursor cell throws: reported FAILED, never silently reset
  if (!o || o.v !== 1 || !(o.cursor === null || typeof o.cursor === 'string') || !Number.isInteger(o.skip) || (o.skip as number) < 0 || typeof o.dirty !== 'boolean' || !(o.restUntilMs === null || Number.isFinite(o.restUntilMs))) throw new Error('BACKFILL_CURSOR_INVALID');
  return o as Cursor;
}

export interface BackfillPorts { kv: KvStore; clock: Clock; governance: GovernanceStore; campaigns: CampaignRecordReader; deletionInProgress?: () => Promise<boolean>; limits?: Partial<typeof BACKFILL_LIMITS> }

export async function priorityIndexBackfillStep(p: BackfillPorts): Promise<StepBody> {
  const L = { ...BACKFILL_LIMITS, ...(p.limits ?? {}) };
  if ((await p.campaigns.listKeys(CAMPAIGN_HEAD_PREFIX, null, 1)).keys.length === 0) return null;   // idle: no campaign, nothing else is read
  if (!p.deletionInProgress) return { skip: 'DELETION_STATE_UNKNOWN' };
  if (await p.deletionInProgress()) return { skip: 'DELETION_IN_PROGRESS' };
  const cell = await p.governance.get(cursorKey); const st = parseCursor(cell?.value); const now = p.clock.nowMs();
  if (st.restUntilMs !== null && now < st.restUntilMs) return { skip: 'REST' };
  const page = await p.campaigns.listKeys(CAMPAIGN_HEAD_PREFIX, st.cursor, L.PAGE);
  const mayWrite = async (): Promise<boolean> => !(await p.deletionInProgress!());
  const ports = {
    read: (k: string) => p.campaigns.get(k),
    async write(key: string, text: string, mode: 'CREATE' | 'OVERWRITE'): Promise<boolean> {
      try { await p.kv.set(key, text, { ttl: ttlFor('CAMPAIGN_PRIORITY_INDEX'), ...(mode === 'CREATE' ? { failIfExists: true } : {}) }); return true; }
      catch (e) { if (mode === 'CREATE' && isAlreadyExists(e)) return false; throw e; }
    },
    async entryOf(id: string) { const rec = await loadItemRecord(p.campaigns, id); return rec === null ? null : priorityEntryOf(itemPayloadOf(rec)); },
    mayWrite,
  };
  const budget: ReconcileBudget = { builds: L.BUILDS, reads: L.READS, overwrite: true };
  const n = { visited: 0, sealed: 0, already: 0, blocked: 0, built: 0, written: 0 }; const failed: string[] = [];
  let dirty = st.dirty; let stopAt: number | null = null; let stopReason: string | null = null;
  for (let i = st.skip; i < page.keys.length; i++) {
    const id = page.keys[i].slice(CAMPAIGN_HEAD_PREFIX.length);
    if (!CAMPAIGN_ID.test(id)) continue;
    try {
      const rec = await loadCampaignRecord(p.campaigns, id); if (rec === null) continue;   // a campaign that is gone is not visited again and nothing is created for it
      const c = campaignPayloadOf(rec); if (c.status === 'DRAFT') continue;   // items may not all exist yet: the materialiser seals the index itself in its final batch
      const r = await reconcileCampaignIndex(ports, { campaignId: c.rootRecordId, itemSetHash: c.scopeResolution.itemSetHash, itemRecordIds: c.itemRecordIds }, budget);
      budget.builds -= r.builtShards; budget.reads -= r.readShards; n.visited++; n.built += r.builtShards; n.written += r.writtenKeys;
      if (r.builtShards > 0 || r.writtenKeys > 0) dirty = true;
      if (r.status === 'BUDGET' || r.status === 'STOPPED') { stopAt = i; stopReason = r.status === 'STOPPED' ? 'DELETION_IN_PROGRESS' : 'BUDGET'; dirty = true; break; }
      if (r.status === 'SEALED') n.sealed++; else if (r.status === 'ALREADY_SEALED') n.already++; else { n.blocked++; failed.push(`${r.status}:${r.detail ?? ''}`.slice(0, 40)); }
    } catch (e) {
      if (isRateLimited(e)) { stopAt = i; stopReason = 'RATE_LIMITED'; dirty = true; break; }   // quota: stop at this campaign, resume here next run
      dirty = true; failed.push(e instanceof Error ? `${e.name}:${e.message}`.slice(0, 40) : 'UNKNOWN');
    }
  }
  let next: Cursor;
  if (stopAt !== null) next = { v: 1, cursor: st.cursor, skip: stopAt, dirty: true, restUntilMs: null };
  else if (page.next === null) next = { v: 1, cursor: null, skip: 0, dirty: false, restUntilMs: dirty ? null : now + L.REST_MS };   // lap complete: a lap that changed nothing rests
  else next = { v: 1, cursor: page.next, skip: 0, dirty, restUntilMs: null };
  if (stopReason !== 'DELETION_IN_PROGRESS' && await mayWrite()) await p.governance.transact([{ key: cursorKey, expectVersion: cell ? cell.version : null, value: JSON.stringify(next) }]);   // a lost race only repeats idempotent work
  if (failed.length > 0 && stopReason === null) throw new Error(`PRIORITY_INDEX_BACKFILL:${[...new Set(failed)].sort().join(',').slice(0, 100)}`);
  return `visited=${n.visited} sealed=${n.sealed} verified=${n.already} blocked=${n.blocked} shardsBuilt=${n.built} written=${n.written}${stopReason ? ` stopped=${stopReason}` : ''}`;
}

/** Per-invocation memo of the campaign LISTING only (steps D and P ask the same "is there any campaign" question; `get` is never memoised). Nothing outlives the invocation. */
export function memoizeCampaignListing(c: CampaignRecordReader | null): CampaignRecordReader | null {
  if (c === null) return null;
  const seen = new Map<string, Promise<Awaited<ReturnType<CampaignRecordReader['listKeys']>>>>();
  return { get: (k) => c.get(k), listKeys: async (prefix, cursor, limit) => { const key = JSON.stringify([prefix, cursor, limit]); let q = seen.get(key); if (q === undefined) { q = c.listKeys(prefix, cursor, limit); seen.set(key, q); q.catch(() => seen.delete(key)); } const r = await q; return { keys: [...r.keys], next: r.next }; } };
}
