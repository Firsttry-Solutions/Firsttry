/** R77 B5: the campaign priority index wired into the health queue ordering, with a deterministic documented rule, an ordering-basis disclosure, bounded reads and safe states. */
import { describe, it, expect } from 'vitest';
import { healthQueue, type HealthInput } from '../../../../src/domain/enterprise/inventory/health';
import { campaignPriorityItems, summariseCampaignPriority, ORDERING_BASIS } from '../../../../src/domain/enterprise/inventory/healthPriority';
import { healthDisplay } from '../../../../src/domain/enterprise/inventory/display';
import { readCampaignPriority } from '../../../../src/infra/enterprise/healthPriorityReader';
import { KEY_FAMILIES } from '../../../../src/domain/enterprise/storageKeys';
import { listWorld } from '../../../support/enterprise/remediationListWorld.mts';

const NOW = Date.UTC(2026, 11, 9);
const base: HealthInput = { nowMs: NOW, run: { collectedAtMs: NOW - 86_400_000, datasetStates: { accounts: 'COMPLETE', projects: 'COMPLETE' } }, findingsBySeverity: { MEDIUM: 1 }, projectsNotEvaluated: 0, sharedSchemes: [], accounts: { total: 10, inactive: 0, state: 'COMPLETE' }, inventory: null };
const e = (severity: string, exposure = 1, reviewable = true) => ({ reviewItemId: 'r', findingId: 'f', projectId: 'p', severity, exposure, reviewable, notReviewableReasons: [] }) as never;
const sevOf = (id: string): string => ['HIGH', 'MEDIUM', 'LOW', 'INFO'][Number(id.slice(4)) % 4];
const counting = (kv: any) => { const c = { gets: 0, lists: 0 }; return { c, r: { get: async (k: string) => { c.gets++; return kv.get(k); }, listKeys: async (p: string, cur: string | null, l: number) => { c.lists++; return kv.listKeys(p, cur, l); } } }; };

describe('deterministic ordering rule (pure)', () => {
  it('bands reviewable items by stored severity; unknown severity is MEDIUM-banded and counted, never informational; not-reviewable items are not counted', () => {
    const s = summariseCampaignPriority('OK', 'K', 6, [e('CRITICAL', 4), e('HIGH', 1), e('MEDIUM'), e('BOGUS', 2), e('LOW'), e('INFO'), e('HIGH', 9, false)]);
    expect(s).toMatchObject({ bands: { P1: 2, P2: 2, P3: 2 }, unknownSeverity: 1, topExposure: 4, reviewableCount: 6 });
    const items = campaignPriorityItems(s); expect(items.map((x) => x.priority)).toEqual(['P1', 'P2', 'P3']);
    expect(items[1].why).toMatch(/unknown severity/); expect(items.every((x) => x.basis === 'OBSERVED' && x.nextStep.length > 8)).toBe(true);
  });
  it('same input gives the same queue (deterministic); the campaign P1 item sorts before P2 findings and after evidence gaps; equal priorities keep rule order', () => {
    const c = summariseCampaignPriority('OK', 'K', 3, [e('HIGH'), e('MEDIUM'), e('LOW')]);
    const q = healthQueue({ ...base, campaign: c, run: { collectedAtMs: NOW - 86_400_000, datasetStates: { accounts: 'PARTIAL' } } });
    expect(JSON.stringify(healthQueue({ ...base, campaign: c }))).toBe(JSON.stringify(healthQueue({ ...base, campaign: c })));
    const titles = q.map((x) => `${x.priority} ${x.title}`); const iEv = titles.findIndex((t) => /Evidence incomplete/.test(t)), iCamp1 = titles.findIndex((t) => /^P1 .*campaign/.test(t)), iFind = titles.findIndex((t) => /^P2 .*access finding/.test(t)), iCamp2 = titles.findIndex((t) => /^P2 .*campaign/.test(t));
    expect(iEv).toBeLessThan(iCamp1); expect(iCamp1).toBeLessThan(iFind); expect(iFind).toBeLessThan(iCamp2);   // P2: access finding (earlier rule) before the campaign P2 item
    const pr = q.map((x) => x.priority); expect([...pr].sort()).toEqual(pr);
  });
  it('no index states add nothing (NOT_READ, NO_CAMPAIGN) or one UNKNOWN item (NOT_SEALED, READ_ERROR, RATE_LIMITED); an absent campaign leaves the queue unchanged', () => {
    const plain = JSON.stringify(healthQueue(base));
    for (const st of ['NOT_READ', 'NO_CAMPAIGN'] as const) expect(JSON.stringify(healthQueue({ ...base, campaign: summariseCampaignPriority(st, null, 0, []) }))).toBe(plain);
    expect(JSON.stringify(healthQueue({ ...base, campaign: undefined }))).toBe(plain);
    for (const st of ['NOT_SEALED', 'READ_ERROR', 'RATE_LIMITED'] as const) { const it = campaignPriorityItems(summariseCampaignPriority(st, null, 5, [])); expect(it).toHaveLength(1); expect(it[0]).toMatchObject({ basis: 'UNKNOWN', priority: 'P3' }); }
  });
  it('the ordering basis is disclosed in the display and carries no overclaim', () => {
    const d = healthDisplay({ statement: 's', orderingBasis: ORDERING_BASIS, items: [], itemsTotal: 0, financial: { inactiveAccountsObserved: null, reason: 'r' } });
    expect(JSON.stringify(d)).toContain('Ordering basis'); expect(ORDERING_BASIS).toMatch(/no score/); expect(ORDERING_BASIS).toMatch(/not read here/);
    for (const banned of [/tamper[- ]evident/i, /complete deletion/i, /all[- ]clear/i]) expect(ORDERING_BASIS + JSON.stringify(campaignPriorityItems(summariseCampaignPriority('OK', 'K', 1, [e('HIGH')])))).not.toMatch(banned);
  });
});

describe('reader over a real sealed campaign index (bounded, isolated, never partial)', () => {
  it('reads manifest + ceil(n/25) shards (no item records), summarises by band, and is isolated per installation', async () => {
    const a = await listWorld(130, sevOf); const { c, r } = counting(a.kv);
    const s = await readCampaignPriority(r as never);
    expect(s.status).toBe('OK'); expect(s.reviewableCount).toBe(130); expect(s.bands.P1 + s.bands.P2 + s.bands.P3).toBe(130);
    expect(s.bands).toEqual({ P1: 33, P2: 33, P3: 64 });
    const shardReads = Math.ceil(130 / 25); expect(c.gets).toBeLessThanOrEqual(shardReads + 1 + 2 * 50 * 2 + 10);   // manifest + shards + campaign selection
    const itemFamilyReads = a.kv.kv.listByPrefix(KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix).filter((k: string) => !k.startsWith(KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix + 'ctr:')).length; expect(itemFamilyReads)   // the contributor-index ready marker (cpx:ctr:, R77 decisions) shares the prefix but is not a priority shard
    ; expect(itemFamilyReads).toBe(shardReads + 1);
    const b = await listWorld(30, () => 'LOW'); const sb = await readCampaignPriority(counting(b.kv).r as never);
    expect(sb.bands).toEqual({ P1: 0, P2: 0, P3: 30 }); expect(s.bands.P3).not.toBe(30);   // two installations never mix
  });
  it('a damaged or foreign shard, or a damaged manifest, is NOT_SEALED (no partial or mixed index); unwired is NOT_READ; no campaign is NO_CAMPAIGN; a throwing store is READ_ERROR', async () => {
    const w = await listWorld(60, sevOf); const [k0] = w.kv.kv.listByPrefix(KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix).filter((k) => !k.endsWith(':manifest')).sort();
    w.kv.tamper(k0, (w.kv.kv.get(k0) as string).replace(/"HIGH"/g, '"LOW"')); expect((await readCampaignPriority(counting(w.kv).r as never)).status).toBe('NOT_SEALED');
    const m = await listWorld(60, sevOf); const mk = m.kv.kv.listByPrefix(KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix).find((k) => k.endsWith(':manifest'))!; m.kv.tamper(mk, 'garbage');
    expect((await readCampaignPriority(counting(m.kv).r as never)).status).toBe('NOT_SEALED');
    expect((await readCampaignPriority(undefined)).status).toBe('NOT_READ');
    expect((await readCampaignPriority({ get: async () => null, listKeys: async () => ({ keys: [], next: null }) })).status).toBe('NO_CAMPAIGN');
    expect((await readCampaignPriority({ get: async () => { throw new Error('boom'); }, listKeys: async () => { throw new Error('boom'); } })).status).toBe('READ_ERROR');
    expect((await readCampaignPriority({ get: async () => { throw Object.assign(new Error('x'), { code: 'RATE_LIMITED' }); }, listKeys: async () => { throw Object.assign(new Error('x'), { code: 'RATE_LIMITED' }); } })).status).toBe('RATE_LIMITED');
  });
  it('the largest campaign (1000 items) is read with a bounded number of index reads (manifest + 40 shards)', async () => {
    const w = await listWorld(1000, sevOf); const { r } = counting(w.kv); const base = w.kv.kv.listByPrefix(KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix).filter((k: string) => !k.startsWith(KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix + 'ctr:')).length;   // priority shards + manifest only (cpx:ctr: marker excluded)
    const reads: string[] = []; const wrapped = { get: async (k: string) => { reads.push(k); return (r as any).get(k); }, listKeys: (r as any).listKeys };
    const s = await readCampaignPriority(wrapped as never); expect(s.status).toBe('OK'); expect(s.reviewableCount).toBe(1000);
    expect(reads.filter((k) => k.startsWith(KEY_FAMILIES.CAMPAIGN_PRIORITY_INDEX.prefix)).length).toBe(41); expect(base).toBe(41);
  }, 120000);
});
