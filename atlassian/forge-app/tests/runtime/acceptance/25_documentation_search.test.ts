/** R68 lane B/C: configuration documentation (OBSERVED vs UNKNOWN, exportable, deterministic) and inventory search (case-insensitive, PARTIAL and unavailable sections named, no absence claim). Local proof through the registered keys. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { collectInventoryAll } from '../../support/runtime/inventoryHelpers.mts';
import { checkQuery, searchInventory } from '../../../src/domain/enterprise/inventory/documentation';

const who = { accountId: 'SYN_admin' };
const fld = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, name, schema: { type: 'string', custom: 'x' }, isLocked: false, screensCount: 2, contextsCount: 1, lastUsed: { type: 'NO_INFORMATION' }, ...over });
const fresh = () => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'doc', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });

describe('configuration documentation and inventory search', () => {
  it('no snapshot: both keys say so; with a snapshot the documentation is deterministic, states UNKNOWN sources, and search finds names and ids case-insensitively', async () => {
    const a = fresh();
    expect(await a.call('ft_getConfigDocumentation_v1', {}, who)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
    expect(await a.call('ft_searchInventory_v1', { query: 'team' }, who)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
    const jf = a.rt.world.jira.fieldData;
    jf.fields = [fld('customfield_1', 'Team'), fld('customfield_2', 'team lead', { screensCount: 0 }), fld('summary', 'Summary', { schema: { type: 'string' } })]; jf.issueTypes = [{ id: '10', name: 'Bug' }];
    await collectInventoryAll(a, 'doc-snap-00001');
    const d1 = (await a.call('ft_getConfigDocumentation_v1', {}, who)).data; const d2 = (await a.call('ft_getConfigDocumentation_v1', { seq: 1 }, who)).data;
    expect(d1.document.contentHash).toBe(d2.document.contentHash); expect(d1.filename).toBe(d2.filename); expect(d1.filename).toMatch(/^firsttry-configuration-documentation-v1-[0-9a-f]{12}\.txt$/);
    expect(d1.text).toMatch(/Team/); expect(d1.text).toMatch(/\[UNKNOWN\] Workflows/); expect(d1.text).toMatch(/not a backup, not a certification/); expect(d1.text).toMatch(/Content hash/);
    expect(d1.auditEventIds.length).toBe(1);
    expect(JSON.stringify(d1)).not.toMatch(/SYN_|accountId|@[a-z]+\./);
    const s = (await a.call('ft_searchInventory_v1', { query: 'TEAM' }, who)).data;
    expect(s.sections.find((x: any) => x.id === 'fields').matches.map((m: any) => m.name)).toEqual(['Team', 'team lead']);
    expect((await a.call('ft_searchInventory_v1', { query: 'customfield_2' }, who)).data.sections.find((x: any) => x.id === 'fields').matchCount).toBe(1);
    expect((await a.call('ft_searchInventory_v1', { query: 'bug' }, who)).data.sections.find((x: any) => x.id === 'issueTypes').matches[0]).toMatchObject({ id: '10', name: 'Bug' });
    expect(s.statement).toMatch(/not evidence of absence/); expect(s.statement).toMatch(/Filters and dashboards are not part/); expect(JSON.stringify(s.display)).toMatch(/Search results/);
    for (const bad of [{}, { query: 'a' }, { query: 'x'.repeat(101) }, { query: 5 }, { query: 'ab', extra: 1 }, { query: 'ab', seq: 0 }]) expect(await a.call('ft_searchInventory_v1', bad, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    for (const bad of [{ seq: 'x' }, { x: 1 }]) expect(await a.call('ft_getConfigDocumentation_v1', bad, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await a.call('ft_searchInventory_v1', { query: 'ab', seq: 9 }, who)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
    a.transport.script = 'NOT_ADMIN'; expect(await a.call('ft_getConfigDocumentation_v1', {}, who)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
    expect(await a.call('ft_searchInventory_v1', { query: 'team' }, who)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  }, 300000);

  it('pure semantics: an expired or missing list is NOT searched and says so; a PARTIAL section warns; the query check normalises and bounds', () => {
    expect(checkQuery(' ab ')).toEqual({ ok: true, query: 'ab' }); expect(checkQuery('a')).toMatchObject({ ok: false, code: 'QUERY_TOO_SHORT' }); expect(checkQuery(null)).toMatchObject({ ok: false, code: 'QUERY_NOT_TEXT' });
    const src = { seq: 3, recordId: 'r', contentHash: 'h', createdAtUtc: '2026-12-07T00:00:00.000Z' };
    const sec = (state: string) => ({ state, reason: state === 'COMPLETE' ? null : 'PAGE_BUDGET', readCount: 1, dataset: null });
    const payload: any = { accounts: { state: 'COMPLETE', total: 1, active: 1, inactive: 0, byType: {} }, groups: { state: 'UNKNOWN', basis: 'OBSERVED_IN_PERMISSION_SCHEME_GRANTS', names: [], totalObserved: 0 }, fields: sec('PARTIAL'), trashedFields: sec('COMPLETE') };
    const expired = searchInventory({ payload, fields: null, trashed: [{ i: 'x', n: 'Gone', d: null }], listsState: 'RAW_EXPIRED', source: src } as any, 'gone');
    const f = expired.sections.find((x) => x.id === 'fields')!; expect(f.searched).toBe(false); expect(f.note).toMatch(/expired/);
    expect(expired.sections.find((x) => x.id === 'trashed')!.matchCount).toBe(1); expect(expired.sections.find((x) => x.id === 'schemes')!.note).toMatch(/before the catalogues existed/);
    const partial = searchInventory({ payload, fields: [{ i: 'f1', n: 'Alpha', t: 'string', c: true, s: null, x: null, u: 'UNKNOWN', d: null, r: false }], trashed: [], listsState: 'LOADED', source: src } as any, 'zzz');
    const pf = partial.sections.find((x) => x.id === 'fields')!; expect(pf.searched).toBe(true); expect(pf.matchCount).toBe(0); expect(pf.note).toMatch(/PARTIAL.*not evidence of absence/);
  });
});

import { diffInventory } from '../../../src/domain/enterprise/inventory/inventory';
import { snapshotChangeDisplay } from '../../../src/domain/enterprise/inventory/display';
describe('inventory drift names the attribute that changed in every section', () => {
  const sec = (items?: unknown) => ({ state: 'COMPLETE', reason: null, readCount: 1, dataset: null, ...(items ? { items } : {}) });
  const load = (seq: number, h: number | null, sub: boolean, projects: number) => ({
    payload: { event: 'INVENTORY_SNAPSHOT', schema: 'ft.inventory@1', seq, source: { runId: null, runContentHash: null }, accounts: { state: 'COMPLETE', total: 1, active: 1, inactive: 0, byType: {} }, groups: { state: 'COMPLETE', basis: 'OBSERVED_IN_PERMISSION_SCHEME_GRANTS', names: [], totalObserved: 0 }, fields: sec(), trashedFields: sec(), catalogs: { groupCatalogue: sec(), issueTypes: sec(), schemes: { state: 'COMPLETE', reason: null, items: [{ i: 's1', n: 'Default', p: projects }] } } },
    fields: [], trashed: [], groupCatalogue: [{ i: 'g1', n: 'devs' }], issueTypes: [{ i: '10', n: 'Task', s: sub, h, p: false }], listsState: 'LOADED',
  }) as never;
  it('an issue type hierarchy or sub-task change and a scheme project-count change are reported under their own names (not another section label), and shown in the change display', () => {
    const d: any = diffInventory(load(1, 0, false, 3), load(2, 1, true, 5));
    expect(d.issueTypes.changed).toEqual([{ id: '10', changes: ['subtask', 'hierarchyLevel'] }]);
    expect(d.schemes.changed).toEqual([{ id: 's1', changes: ['projectCount'] }]);
    expect(JSON.stringify(d)).not.toMatch(/trashedDate/);
    const text = JSON.stringify(snapshotChangeDisplay(d, { fromSeq: 1, toSeq: 2, fromAtUtc: 'a', toAtUtc: 'b' }));
    expect(text).toMatch(/Issue types changed: 10/); expect(text).toMatch(/Permission schemes changed: s1.*projectCount|projectCount/);
    expect((diffInventory(load(1, 0, false, 3), load(2, 0, false, 3)) as any).schemes.changed).toEqual([]);
  });
});
