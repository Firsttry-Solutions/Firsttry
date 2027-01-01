// Phase 4 timeline (src/phase4/timeline.ts): read-only, append-only, fail-closed. Rewritten onto the store the module really uses: it reads and writes through '@forge/kvs', but the earlier
// version mocked '@forge/api' storage, so most tests ran against an empty store and passed without checking what they claimed to, and the append test compared a timeline object the function had
// itself modified. About a dozen documentation-only tests (assertions of a constant) are replaced by real checks (source and file checks below) or removed where nothing could be checked.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const kv = new Map<string, unknown>(); const failGet = { on: false };
vi.mock('@forge/kvs', () => ({ kvs: {
  get: vi.fn(async (k: string) => { if (failGet.on) throw new Error('Storage unavailable'); return kv.has(k) ? structuredClone(kv.get(k)) : null; }),
  set: vi.fn(async (k: string, v: unknown) => { kv.set(k, structuredClone(v)); }),
} }));
import { kvs } from '@forge/kvs';
import { getTimeline, detectChanges, detectChangesOutcome, appendChanges } from '../../src/phase4/timeline';
import type { Phase4ChangeEvent, Phase4Timeline } from '../../src/phase4/types';

const CLOUD = 'test-cloud-123', NOW = '2026-01-15T10:00:00.000Z';
const ev = (n: string, over: Partial<Phase4ChangeEvent> = {}): Phase4ChangeEvent => ({ id: `${NOW}_${n}`, detectedAt: NOW, changeType: 'JIRA_SETTING_CHANGED', settingKey: 'customFieldCount', description: `${n} change`, previousValue: 1, currentValue: 2, sourceMetric: 'phase2:customFieldCount', recordedAt: NOW, ...over });
beforeEach(() => { kv.clear(); failGet.on = false; vi.mocked(kvs.get).mockClear(); vi.mocked(kvs.set).mockClear(); });

describe('getTimeline', () => {
  it('returns a read-only copy of the stored events with exactly the documented fields (no actions, severity or stats)', async () => {
    const stored: Phase4Timeline = { cloudId: CLOUD, events: [ev('1')], lastUpdatedAt: NOW, totalEvents: 1 }; kv.set(`phase4:timeline:${CLOUD}`, stored);
    const r = await getTimeline(CLOUD);
    expect(r.isAvailable).toBe(true); expect(r.events).toEqual(stored.events); expect(r.totalEventCount).toBe(1);
    expect(Object.keys(r).sort()).toEqual(['events', 'isAvailable', 'lastUpdatedAt', 'totalEventCount']);
    r.events.push(ev('x')); expect((kv.get(`phase4:timeline:${CLOUD}`) as Phase4Timeline).events).toHaveLength(1);   // changing the answer does not change the store
  });
  it('is available and empty when nothing is stored yet', async () => { const r = await getTimeline(CLOUD); expect(r.isAvailable).toBe(true); expect(r.events).toEqual([]); expect(r.totalEventCount).toBe(0); });
  it('fails closed for a missing or blank cloud id without touching storage', async () => {
    for (const bad of ['', '   ']) { const r = await getTimeline(bad); expect(r.isAvailable).toBe(false); expect(r.events).toHaveLength(0); expect(r.unavailableReason).toBe('Invalid cloud ID'); }
    expect(kvs.get).not.toHaveBeenCalled();
  });
  it('says "not available" with a reason when storage throws (never an empty list that looks like "no changes")', async () => {
    failGet.on = true; const r = await getTimeline(CLOUD); expect(r.isAvailable).toBe(false); expect(r.unavailableReason).toContain('Failed to retrieve'); expect(r.unavailableReason).toContain('Storage unavailable');
  });
});

describe('detectChanges (Phase 2 metric deltas only)', () => {
  it('reports exactly the metric that changed', async () => {
    kv.set(`phase2:metrics:${CLOUD}`, { customFieldCount: 5, workflowCount: 3, screenCount: 8 });
    const changes = await detectChanges(CLOUD, { customFieldCount: 6, workflowCount: 3, screenCount: 8 });
    expect(changes).toHaveLength(1); expect(changes[0]).toMatchObject({ settingKey: 'customFieldCount', previousValue: 5, currentValue: 6, changeType: 'JIRA_SETTING_CHANGED' });
  });
  it('reports nothing when nothing changed, and nothing when there is no earlier snapshot', async () => {
    kv.set(`phase2:metrics:${CLOUD}`, { customFieldCount: 5 }); expect(await detectChanges(CLOUD, { customFieldCount: 5 })).toHaveLength(0);
    kv.clear(); expect(await detectChanges(CLOUD, { customFieldCount: 5 })).toHaveLength(0);
  });
  it('a storage failure is { ok: false, code }, never the same answer as "nothing changed"', async () => {
    failGet.on = true; const o = await detectChangesOutcome(CLOUD, { customFieldCount: 5 }); expect(o.ok).toBe(false); expect('code' in o && typeof o.code === 'string' && o.code.length > 0).toBe(true);
  });
});

describe('appendChanges (append-only)', () => {
  it('puts new events first, keeps the earlier events exactly as they were, and stores the new total', async () => {
    const old = ev('old', { settingKey: 'customFieldCount' }), fresh = ev('new', { settingKey: 'workflowCount', previousValue: 3, currentValue: 4, sourceMetric: 'phase2:workflowCount' });
    kv.set(`phase4:timeline:${CLOUD}`, { cloudId: CLOUD, events: [old], lastUpdatedAt: NOW, totalEvents: 1 } satisfies Phase4Timeline);
    const result = await appendChanges(CLOUD, [fresh]);
    expect(result.events).toEqual([fresh, old]); expect(result.totalEvents).toBe(2);
    expect((kv.get(`phase4:timeline:${CLOUD}`) as Phase4Timeline).events).toEqual([fresh, old]);
    expect(vi.mocked(kvs.set)).toHaveBeenCalledWith(`phase4:timeline:${CLOUD}`, expect.objectContaining({ totalEvents: 2 }));
  });
  it('starts a timeline when there is none, returns the current one when given no events, and rejects a blank cloud id', async () => {
    const r = await appendChanges(CLOUD, [ev('a')]); expect(r.events).toHaveLength(1); expect(r.totalEvents).toBe(1);
    const same = await appendChanges(CLOUD, []); expect(same.events).toHaveLength(1);
    await expect(appendChanges('  ', [ev('b')])).rejects.toThrow(/Invalid cloud ID/);
  });
});

describe('sealed spec checks that can be made on the files', () => {
  const dir = join(__dirname, '..', '..', 'src', 'phase4'), source = readFileSync(join(dir, 'timeline.ts'), 'utf8');
  it('has no REST route, endpoint or API file in src/phase4', () => { expect(readdirSync(dir).filter((f) => /^(api|routes|endpoints)\./i.test(f))).toEqual([]); });
  it('makes no Jira API call (it only reads stored Phase 2 metrics)', () => { expect(source).not.toMatch(/requestJira|asUser\(|asApp\(|@forge\/api\b.*route/); expect(source).toMatch(/@forge\/kvs/); });
  it('has no update or delete of timeline events (append-only): the only writes are kvs.set of the timeline, the scheduler state and the metrics snapshot', () => {
    expect(source).not.toMatch(/kvs\.delete|\.splice\(|events\.pop\(|events\.shift\(/);
  });
});
