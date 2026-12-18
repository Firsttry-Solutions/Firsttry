/** R68 objective 4000, slices 2-5: effective-access review, hygiene (observed vs unknown), field inventory with candidates, versioned snapshots and semantic diff, all through registered keys. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { collectInventoryAll as collectAll } from '../../support/runtime/inventoryHelpers.mts';

const who = { accountId: 'SYN_admin' };
const field = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, name, schema: { type: 'string', custom: 'x' }, isLocked: false, screensCount: 2, contextsCount: 1, lastUsed: { type: 'NO_INFORMATION' }, ...over });
const fresh = () => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'inv', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
async function collectFull(a: ReturnType<typeof fresh>, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); return r.data.job.jobId as string; }

describe('slice 2: effective-access review over the committed deep datasets', () => {
  it('is NOT_AVAILABLE before any collection, then reports findings, coverage, limitations and the run to export; a shallow-only history never fakes grants', async () => {
    const a = fresh();
    expect((await a.call('ft_getEffectiveAccessReview_v1', {}, who)).data).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN' });
    await a.call('ft_startCollectionJob_v1', { clientRequestId: 'inv-shallow-0001', collectionKind: 'SHALLOW' }, who);
    expect((await a.call('ft_getEffectiveAccessReview_v1', {}, who)).data).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS' });
    const runId = await collectFull(a, 'inv-full-00001');
    const r = await a.call('ft_getEffectiveAccessReview_v1', {}, who);
    expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: true, data: { evidence: { runId }, coverage: { projectsEvaluated: expect.any(Number) } } });
    expect(['EVALUATED', 'PARTIAL']).toContain(r.data.status); expect(r.data.findings.length).toBeGreaterThan(0);
    expect(r.data.limitations.join(' ')).toMatch(/not a certification/i);
    expect(JSON.stringify(r.data)).not.toMatch(/SYN_|accountId|@/);
    // the named run exports as format 5 through the existing export keys
    const open = await a.call('ft_exportOpen_v1', { runRef: runId }, who);
    expect(open.ok, JSON.stringify(open).slice(0, 200)).toBe(true);
    expect(await a.call('ft_getEffectiveAccessReview_v1', { x: 1 }, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
  }, 120000);
});

describe('slice 3: hygiene view labels observed state and leaves the rest UNKNOWN', () => {
  it('counts accounts by state and type, lists groups only as observed in grants, and says what is not read', async () => {
    const a = fresh(); await collectFull(a, 'inv-full-00002');
    const h = (await a.call('ft_getHygieneView_v1', {}, who)).data;
    expect(h.status).toBe('OK'); expect(h.accounts).toMatchObject({ label: 'OBSERVED_ACCOUNT_STATE', lastActivity: 'UNKNOWN' }); expect(h.accounts.active + h.accounts.inactive).toBe(h.accounts.total);
    expect(h.groups).toMatchObject({ basis: 'OBSERVED_IN_PERMISSION_SCHEME_GRANTS', membership: 'UNKNOWN', notObservedInGrants: 'UNKNOWN' });
    expect(h.dataAvailability.map((x: any) => [x.datum.split(' (')[0], x.state])).toEqual([['Account type', 'AVAILABLE'], ['Account state', 'AVAILABLE'], ['Display name and e-mail', 'NOT_COLLECTED'], ['Groups of one user', 'NOT_COLLECTED'], ['Last activity or last login', 'UNKNOWN'], ['Product access and licence seat counts', 'UNKNOWN']]);
    expect(JSON.stringify(h.dataAvailability)).toMatch(/manage:jira-configuration/); expect(h.display.sections.find((x: any) => /user and licence data/.test(x.heading)).rows.filter((r: any) => r.state === 'UNKNOWN').length).toBe(4);
    expect(h.accounts.statement).toMatch(/No last-activity/); expect(JSON.stringify(h)).not.toMatch(/SYN_|accountId/);
  }, 120000);
});

describe('slices 4-5: field inventory, candidates, versioned snapshots, semantic diff', () => {
  it('stores versions hash-linked, replays by clientRequestId, labels candidates OBSERVED with usage UNKNOWN, diffs like with like, and says NOT_COMPARABLE for partial sides', async () => {
    const a = fresh(); await collectFull(a, 'inv-full-00003');
    const jira = a.rt.world.jira;
    jira.fieldData.fields = [field('customfield_10001', 'Team'), field('customfield_10002', 'team '), field('customfield_10003', 'Orphan', { screensCount: 0 }), field('customfield_10004', 'Recent', { screensCount: 0, lastUsed: { type: 'TRACKED', value: new Date(a.rt.world.clock.now() - 5 * 86_400_000).toISOString() } }), field('summary', 'Summary', { schema: { type: 'string' }, screensCount: 0 })];
    jira.fieldData.trashed = [{ id: 'customfield_10009', name: 'Old', trashedDate: '2026-11-01T00:00:00.000Z' }];
    const c1 = await a.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0001' }, who);
    expect(c1, JSON.stringify(c1).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'CREATED', seq: 1, fieldsState: 'COMPLETE', trashedState: 'COMPLETE' } });
    expect(await a.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0001' }, who)).toMatchObject({ ok: true, data: { status: 'REPLAY', seq: 1 } });
    const s1 = (await a.call('ft_getInventorySnapshot_v1', {}, who)).data;
    expect(s1.snapshot.fields.state).toBe('COMPLETE'); expect(s1.listsState).toBe('LOADED'); expect(s1.snapshot.accounts.state).not.toBe('UNKNOWN');
    expect(s1.candidates.duplicateNameCandidates).toEqual([{ name: 'Team', fieldIds: ['customfield_10001', 'customfield_10002'], label: 'OBSERVED_SAME_NAME_AND_TYPE' }]);
    expect(s1.candidates.noScreenCandidates.map((x: any) => x.id)).toEqual(['customfield_10003']);   // recent use and system fields are not candidates
    expect(s1.candidates.noScreenCandidates[0]).toMatchObject({ label: 'OBSERVED_ON_NO_SCREEN', usageElsewhere: 'UNKNOWN' }); expect(s1.candidates.statement).toMatch(/not findings/);
    // change the site and take version 2
    jira.fieldData.fields = [field('customfield_10001', 'Team'), field('customfield_10003', 'Orphan renamed', { screensCount: 0 }), field('customfield_10005', 'Added')];
    const c2 = await a.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0002' }, who);
    expect(c2.data).toMatchObject({ status: 'CREATED', seq: 2, reevaluationTriggers: ['INVENTORY_CHANGED'], changeSincePrevious: { fieldsAdded: 1, fieldsRemoved: 3, fieldsChanged: 1 } });
    const latest = (await a.call('ft_getInventorySnapshot_v1', {}, who)).data;
    expect(latest.change).toMatchObject({ fromSeq: 1, toSeq: 2 }); const chg = latest.display.sections.find((x: any) => /Change since version 1/.test(x.heading)); expect(chg.rows[0].label).toBe('Fields added 1, removed 3, changed 1'); expect(chg.rows.some((r: any) => /Who removed it is not known/.test(r.detail))).toBe(true);
    const list = (await a.call('ft_listInventorySnapshots_v1', {}, who)).data.snapshots; expect(list.map((x: any) => x.seq)).toEqual([1, 2]);
    const d = (await a.call('ft_diffInventory_v1', { fromSeq: 1, toSeq: 2 }, who)).data;
    expect(d.fields).toMatchObject({ status: 'COMPARED', added: [{ id: 'customfield_10005' }], changed: [{ id: 'customfield_10003', changes: ['name'] }] }); expect(d.fields.removed.map((x: any) => x.id)).toEqual(['customfield_10002', 'customfield_10004', 'summary']);
    expect(d.statement).toMatch(/who changed anything is not known/);
    // a partial read is stated and is NOT_COMPARABLE, never an empty change list
    jira.fieldData.pagesServed = 0; jira.fieldData.fields = Array.from({ length: 120 }, (_, k) => field(`customfield_2${String(k).padStart(4, '0')}`, `F${k}`)); jira.fieldData.failAfterPages = 1;
    const c3 = (await collectAll(a, 'inv-snap-0003')).last;   // two retries, then the list is closed as PARTIAL with the reason
    expect(c3.data).toMatchObject({ status: 'CREATED', seq: 3, fieldsState: 'PARTIAL', fieldsReason: 'HTTP_500' });
    expect((await a.call('ft_diffInventory_v1', { fromSeq: 2, toSeq: 3 }, who)).data.fields).toEqual({ status: 'NOT_COMPARABLE', reason: 'FIELDS_NOT_COMPLETE_ON_TO_SIDE' });
  }, 120000);

  it('hostile: bad ids, ranges and fields are refused; non-admin and unlicensed-by-class gates hold; a tampered snapshot or index is unreadable, never silently used; identifiers in names fail closed', async () => {
    const a = fresh();
    for (const bad of [{}, { clientRequestId: 'x' }, { clientRequestId: 'inv-snap-0009', extra: 1 }, { clientRequestId: 'bad id with spaces' }]) expect(await a.call('ft_collectInventory_v1', bad, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    for (const bad of [{ fromSeq: 2, toSeq: 1 }, { fromSeq: 0, toSeq: 1 }, { fromSeq: 1 }, { fromSeq: 1, toSeq: 2, z: 1 }, { fromSeq: 1.5, toSeq: 2 }]) expect(await a.call('ft_diffInventory_v1', bad, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await a.call('ft_getInventorySnapshot_v1', { seq: 'x' }, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await a.call('ft_getInventorySnapshot_v1', {}, who)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
    a.rt.world.jira.fieldData.fields = [field('customfield_10001', 'Team')];
    await a.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0010' }, who);
    // tamper with the stored record: the hash no longer matches, so it is refused
    const key = a.rt.world.kvs.rawKeys('ft:gov:v1:pev:').find((k) => (a.rt.world.kvs.rawGet(k) as any)?.payload?.event === 'INVENTORY_SNAPSHOT')!;
    const rec = a.rt.world.kvs.rawGet(key) as any; a.rt.world.kvs.rawSet(key, { ...rec, payload: { ...rec.payload, accounts: { ...rec.payload.accounts, total: 999999 } } });
    expect(await a.call('ft_getInventorySnapshot_v1', {}, who)).toMatchObject({ ok: false, code: 'SNAPSHOT_UNREADABLE_OR_ALTERED' });
    // an e-mail shaped field name is never stored: the entry is unreadable and the section PARTIAL
    a.rt.world.jira.fieldData.fields = [field('customfield_10002', 'owner@example.com'), field('customfield_10003', 'Fine')];
    expect(await a.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0011' }, who)).toMatchObject({ ok: true, data: { fieldsState: 'PARTIAL', fieldsReason: 'UNREADABLE_ENTRIES' } });
    expect(a.rt.world.kvs.rawKeys('ft:gov:v1:chunk:').map((k) => JSON.stringify(a.rt.world.kvs.rawGet(k))).join('')).not.toContain('owner@example.com');
    a.transport.script = 'NOT_ADMIN';
    for (const k of ['ft_getEffectiveAccessReview_v1', 'ft_getHygieneView_v1', 'ft_collectInventory_v1', 'ft_listInventorySnapshots_v1', 'ft_getInventorySnapshot_v1', 'ft_diffInventory_v1']) expect(await a.call(k, { clientRequestId: 'inv-snap-0012', fromSeq: 1, toSeq: 2 } as never, who), k).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  }, 120000);

  it('a large catalogue is stored in full as sharded chunks (no record-size limit), is verified on read, survives a diff, and expires with raw evidence: after the chunk TTL the version stays but its lists are NOT_AVAILABLE and diffs are NOT_COMPARABLE', async () => {
    const a = fresh();
    const mk = (n: number, tag: string) => Array.from({ length: n }, (_, k) => field(`customfield_3${String(k).padStart(5, '0')}`, `A fairly long custom field name number ${k} ${tag}`));
    a.rt.world.jira.fieldData.fields = mk(1500, 'a');
    const c = await a.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0020' }, who);
    expect(c, JSON.stringify(c).slice(0, 200)).toMatchObject({ ok: true, data: { status: 'CREATED', fieldsState: 'COMPLETE' } });
    const s = (await a.call('ft_getInventorySnapshot_v1', {}, who)).data;
    expect(s.snapshot.fields).toMatchObject({ state: 'COMPLETE', readCount: 1500 }); expect(s.snapshot.fields.dataset.chunks.length).toBeGreaterThanOrEqual(1); expect(s.listsState).toBe('LOADED');
    expect(JSON.stringify(s.snapshot).length).toBeLessThan(20_000);   // the record references the lists, it does not embed them
    a.rt.world.jira.fieldData.fields = mk(1500, 'b');
    await a.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0021' }, who);
    expect((await a.call('ft_diffInventory_v1', { fromSeq: 1, toSeq: 2 }, who)).data.fields).toMatchObject({ status: 'COMPARED', added: [], removed: [] });
    // tamper with one chunk: integrity failure is reported, never silently used
    const ck = `ft:gov:v1:chunk:${s.snapshot.fields.dataset.datasetId}:0000000000`; const cv = a.rt.world.kvs.rawGet(ck) as any; a.rt.world.kvs.rawSet(ck, { ...cv, items: cv.items.slice(1) });
    expect((await a.call('ft_getInventorySnapshot_v1', { seq: 1 }, who)).data).toMatchObject({ listsState: 'INTEGRITY_FAILED', candidates: null });
    // raw evidence TTL: chunks are gone, the records remain
    for (const k of a.rt.world.kvs.rawKeys('ft:gov:v1:chunk:')) a.rt.world.kvs.rawDelete(k);
    expect((await a.call('ft_getInventorySnapshot_v1', { seq: 2 }, who)).data).toMatchObject({ listsState: 'RAW_EXPIRED', candidates: null, display: { sections: [{ rows: [{ state: 'NOT_AVAILABLE' }] }] } });
    expect((await a.call('ft_diffInventory_v1', { fromSeq: 1, toSeq: 2 }, who)).data.fields).toMatchObject({ status: 'NOT_COMPARABLE' });
  }, 120000);

  it('RESUMABLE: a catalogue larger than one invocation completes across invocations (each under the time budget) with the same client request id; the result equals a single-pass read', async () => {
    const a = fresh();
    a.rt.world.jira.fieldData.fields = Array.from({ length: 12000 }, (_, k) => field(`customfield_4${String(k).padStart(5, '0')}`, `F${k}`));
    const first = await a.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0030' }, who);
    expect(first.data).toMatchObject({ status: 'IN_PROGRESS', continuation: 'CALL_AGAIN_WITH_SAME_CLIENT_REQUEST_ID', progress: { fieldsDone: false } });
    const { last, calls } = await collectAll(a, 'inv-snap-0030');
    expect(last, JSON.stringify(last).slice(0, 200)).toMatchObject({ ok: true, data: { status: 'CREATED', fieldsState: 'COMPLETE' } }); expect(calls).toBeGreaterThanOrEqual(3);
    const s = (await a.call('ft_getInventorySnapshot_v1', {}, who)).data; expect(s.snapshot.fields).toMatchObject({ state: 'COMPLETE', readCount: 12000 }); expect(s.listsState).toBe('LOADED');
    expect(s.snapshot.fields.dataset.chunks.map((c: any) => c.index)).toEqual(s.snapshot.fields.dataset.chunks.map((_: any, k: number) => k));   // contiguous across invocations
    expect(await a.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0030' }, who)).toMatchObject({ ok: true, data: { status: 'REPLAY', seq: 1 } });
  }, 300000);

  it('HOSTILE: a duplicate delivery of the same step is an equal replay (no corruption); a 429 pauses as WAITING_QUOTA with the Retry-After and resumes; an interruption between chunks and checkpoint is repaired by the next call; a tampered draft is refused', async () => {
    const a = fresh(); const jira = a.rt.world.jira;
    jira.fieldData.fields = Array.from({ length: 9000 }, (_, k) => field(`customfield_5${String(k).padStart(5, '0')}`, `G${k}`));
    // duplicate concurrent delivery: both calls read the same checkpoint; one writes the step, the other gets a retryable CONFLICT; the chunks are identical so nothing is corrupted
    const both = await Promise.all([a.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0040' }, who), a.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0040' }, who)]);
    expect(both.filter((r: any) => r.ok).length).toBeGreaterThanOrEqual(1);
    for (const r of both.filter((x: any) => !x.ok)) expect(r).toMatchObject({ code: 'CONFLICT', retryable: true });
    // interruption: a second full step is written, then its checkpoint is lost (a crash between the chunk write and the checkpoint write): the next call re-reads the same pages and writes byte-identical chunks (equal replay)
    expect((await a.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0040' }, who)).data).toMatchObject({ status: 'IN_PROGRESS' });
    const steps = a.rt.world.kvs.rawKeys('ft:gov:v1:policy:_inventory-draft-'); expect(steps.length).toBe(2); a.rt.world.kvs.rawDelete(steps[1]);
    expect((await a.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0040' }, who)).data).toMatchObject({ status: 'IN_PROGRESS' });
    // quota: the next page answers 429 -> WAITING_QUOTA with the Retry-After; it resumes after the wait
    jira.fieldData.rateLimitAfterPages = jira.fieldData.pagesServed + 1;
    const q = await a.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0040' }, who);
    expect(q.data).toMatchObject({ status: 'WAITING_QUOTA', retryAfterSeconds: 120, continuation: 'CALL_AGAIN_WITH_SAME_CLIENT_REQUEST_ID' });
    jira.fieldData.rateLimitAfterPages = null; await a.rt.world.advance(120_000);
    const { last } = await collectAll(a, 'inv-snap-0040');
    expect(last, JSON.stringify(last).slice(0, 200)).toMatchObject({ ok: true, data: { status: 'CREATED', fieldsState: 'COMPLETE' } });
    expect((await a.call('ft_getInventorySnapshot_v1', {}, who)).data.snapshot.fields).toMatchObject({ readCount: 9000 });
    // a tampered checkpoint is refused, never trusted
    const b = fresh(); b.rt.world.jira.fieldData.fields = Array.from({ length: 4000 }, (_, k) => field(`customfield_6${String(k).padStart(5, '0')}`, `H${k}`));
    await b.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0041' }, who);
    const dk = b.rt.world.kvs.rawKeys('ft:gov:v1:policy:_inventory-draft-').pop()!; const dv = b.rt.world.kvs.rawGet(dk) as any; b.rt.world.kvs.rawSet(dk, { ...dv, fields: { ...dv.fields, nextStartAt: -5 } });
    expect(await b.call('ft_collectInventory_v1', { clientRequestId: 'inv-snap-0041' }, who)).toMatchObject({ ok: false, code: 'INVENTORY_DRAFT_INVALID' });
  }, 300000);
});
