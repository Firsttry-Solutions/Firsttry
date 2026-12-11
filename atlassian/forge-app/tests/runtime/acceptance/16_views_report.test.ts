/** R68 batch (XP05/XP17): saved review views (immutable versions, hostile input) and the before/after report (semantic diff in words and as text, never who). Local proof. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { collectInventoryAll } from '../../support/runtime/inventoryHelpers.mts';

const who = { accountId: 'SYN_admin' };
const fld = (id: string, name: string) => ({ id, name, schema: { type: 'string', custom: 'c' }, screensCount: 1 });

describe('saved review views', () => {
  it('built-in views resolve to resolver keys; a saved view is a new immutable version; replay, stale version, unknown reviews, built-in names, duplicates and oversize are refused; a tampered store is refused', async () => {
    const a = makeAcceptance({ identity: 'ON' });
    const g0 = (await a.call('ft_getReviewViews_v1', {}, who)).data;
    expect(g0.seq).toBe(0); expect(g0.builtIn.map((v: any) => v.name)).toEqual(['Overview', 'Configuration', 'Accounts and groups', 'All reviews']); expect(g0.builtIn[0].reviews).toEqual([{ id: 'health', key: 'ft_getHealthQueue_v1', title: 'Health work queue' }, { id: 'access', key: 'ft_getEffectiveAccessReview_v1', title: 'Effective access review' }]);
    const save = (views: unknown, expectedSeq: number) => a.call('ft_saveReviewViews_v1', { views, expectedSeq } as never, who);
    const v1 = [{ name: 'Weekly check', reviews: ['health', 'drift'] }];
    expect(await save(v1, 0)).toMatchObject({ ok: true, data: { status: 'APPLIED', seq: 1 } });
    expect(await save(v1, 0)).toMatchObject({ ok: true, data: { status: 'REPLAY', seq: 1 } });
    expect(await save([{ name: 'Other', reviews: ['access'] }], 0)).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(await save([...v1, { name: 'Second', reviews: ['hygiene'] }], 1)).toMatchObject({ ok: true, data: { status: 'APPLIED', seq: 2 } });
    expect((await a.call('ft_getReviewViews_v1', {}, who)).data.saved.map((v: any) => v.name)).toEqual(['Weekly check', 'Second']);
    const k1 = a.rt.world.kvs.rawGet('ft:gov:v1:policy:_review-views:0000000001') as any, k2 = a.rt.world.kvs.rawGet('ft:gov:v1:policy:_review-views:0000000002') as any;
    expect(k2.previous).toEqual({ seq: 1, contentHash: k1.contentHash });
    for (const bad of [[{ name: 'Overview', reviews: ['health'] }], [{ name: 'x', reviews: ['nope'] }], [{ name: 'x', reviews: [] }], [{ name: 'x', reviews: ['health', 'health'] }], [{ name: '', reviews: ['health'] }], [{ name: '<b>x</b>', reviews: ['health'] }], [{ name: 'x'.repeat(41), reviews: ['health'] }], [{ name: 'x', reviews: ['health'], extra: 1 }], 'x', null, Array.from({ length: 11 }, (_, k) => ({ name: `v${k}`, reviews: ['health'] })), [{ name: 'a', reviews: ['health'] }, { name: 'A', reviews: ['health'] }]])
      expect(await save(bad, 2), JSON.stringify(bad).slice(0, 60)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await a.call('ft_saveReviewViews_v1', { views: [], expectedSeq: -1 } as never, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await a.call('ft_saveReviewViews_v1', { views: [], expectedSeq: 2, extra: 1 } as never, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    a.rt.world.kvs.rawSet('ft:gov:v1:policy:_review-views:0000000002', { ...k2, views: [{ name: 'Weekly check', reviews: ['access'] }] });
    expect(await a.call('ft_getReviewViews_v1', {}, who)).toMatchObject({ ok: false, code: 'VIEWS_STORE_INVALID' });
    expect(await a.call('ft_saveReviewViews_v1', { views: v1, expectedSeq: 1 } as never, { ...who, license: { active: false } })).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    a.transport.script = 'NOT_ADMIN';
    for (const k of ['ft_getReviewViews_v1', 'ft_saveReviewViews_v1', 'ft_getBeforeAfter_v1']) expect(await a.call(k, {}, who), k).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  });
});

describe('before and after report', () => {
  it('needs two versions; reports added, removed and changed fields in words and as deterministic text without saying who; a partial side is NOT_COMPARABLE; hostile ranges refused', async () => {
    const a = makeAcceptance({ identity: 'ON' }); const j = a.rt.world.jira;
    expect((await a.call('ft_getBeforeAfter_v1', {}, who)).data).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'FEWER_THAN_TWO_SNAPSHOTS' });
    j.fieldData.fields = [fld('customfield_1', 'Team'), fld('customfield_2', 'Sprint')]; await collectInventoryAll(a, 'ba-snap-0001');
    j.fieldData.fields = [fld('customfield_1', 'Squad'), fld('customfield_3', 'Epic link')]; await collectInventoryAll(a, 'ba-snap-0002');
    const r = (await a.call('ft_getBeforeAfter_v1', {}, who)).data;
    expect(r).toMatchObject({ status: 'OK', fromSeq: 1, toSeq: 2, filename: 'firsttry-before-after-v1-v2.txt' });
    expect(r.reportText).toMatch(/Fields: 1 added, 1 removed, 1 changed\./); expect(r.reportText).toMatch(/\+ Epic link \(customfield_3\)/); expect(r.reportText).toMatch(/- Sprint \(customfield_2\)/); expect(r.reportText).toMatch(/~ customfield_1: name/);
    expect(r.reportText).toMatch(/who changed anything is not known/); expect(r.reportText).not.toMatch(/SYN_|accountId/);
    expect((await a.call('ft_getBeforeAfter_v1', { fromSeq: 1, toSeq: 2 }, who)).data.reportText).toBe(r.reportText);   // deterministic
    expect(JSON.stringify(r.display)).toMatch(/Who changed them is not known|Who added it is not known/);
    j.fieldData.fields = Array.from({ length: 120 }, (_, k) => fld(`customfield_9${k}`, `F${k}`)); j.fieldData.failAfterPages = j.fieldData.pagesServed + 1;
    await collectInventoryAll(a, 'ba-snap-0003');
    expect((await a.call('ft_getBeforeAfter_v1', {}, who)).data.reportText).toMatch(/Fields: not comparable \(FIELDS_NOT_COMPLETE_ON_TO_SIDE\)\. No change is inferred\./);
    for (const bad of [{ fromSeq: 1 }, { fromSeq: 2, toSeq: 1 }, { fromSeq: 0, toSeq: 2 }, { fromSeq: 1.5, toSeq: 2 }, { fromSeq: 1, toSeq: 2, x: 1 }]) expect(await a.call('ft_getBeforeAfter_v1', bad as never, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect((await a.call('ft_getBeforeAfter_v1', { fromSeq: 1, toSeq: 9 }, who)).data).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'SNAPSHOT_NOT_FOUND' });
  }, 300000);
});
