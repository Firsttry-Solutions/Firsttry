/** R68 batch (XP12 migration readiness, XP15 configuration protection): portable inventory file, integrity check, cross-site comparison by names as candidates only. Local proof; the file is not a backup. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { collectInventoryAll } from '../../support/runtime/inventoryHelpers.mts';
import { contentHashOf } from '../../../src/domain/enterprise/canonical';

const who = { accountId: 'SYN_admin' };
const fld = (id: string, name: string, type = 'string') => ({ id, name, schema: { type, custom: 'c' }, screensCount: 1 });
async function site(name: string, fields: unknown[], groups: unknown[], types: unknown[]) {
  const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name, users: 20, projects: 3, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
  const j = a.rt.world.jira; j.fieldData.fields = fields; j.fieldData.groups = groups; j.fieldData.issueTypes = types;
  await collectInventoryAll(a, `tx-${name}-0001`); return a;
}
const rehash = (d: any) => ({ ...d, documentHash: contentHashOf({ schema: d.schema, exportedAtUtc: d.exportedAtUtc, statement: d.statement, record: d.record, lists: d.lists }) });

describe('export, verify, compare', () => {
  it('exports a stored version as a file; the check proves it intact and equal to the stored version; any change to a list, the record or the hash fails; hostile input is refused', async () => {
    const a = await site('tx-a', [fld('customfield_1', 'Team'), fld('customfield_2', 'Sprint')], [{ groupId: 'g1', name: 'devs' }], [{ id: '1', name: 'Bug' }]);
    const e = await a.call('ft_exportInventorySnapshot_v1', {}, who);
    expect(e, JSON.stringify(e).slice(0, 200)).toMatchObject({ ok: true, data: { seq: 1, filename: expect.stringMatching(/^firsttry-inventory-v1-[0-9a-f]{12}\.json$/) } });
    const doc = e.data.document; expect(doc.statement).toMatch(/not a backup/); expect(JSON.stringify(doc)).not.toMatch(/SYN_|accountId/);
    const v = await a.call('ft_verifyInventoryDocument_v1', { document: doc }, who);
    expect(v.data).toMatchObject({ ok: true, matchesStoredVersion: 1 }); expect(v.data.display.sections[0].rows[0].state).toBe('OBSERVED');
    const t1 = rehash({ ...doc, lists: { ...doc.lists, fields: [...doc.lists.fields.slice(0, 1), { ...doc.lists.fields[1], n: 'Changed' }] } });
    expect((await a.call('ft_verifyInventoryDocument_v1', { document: t1 }, who)).data).toMatchObject({ ok: false, code: 'LIST_HASH_MISMATCH', detail: 'fields' });
    const t2 = rehash({ ...doc, record: { ...doc.record, payload: { ...doc.record.payload, accounts: { ...doc.record.payload.accounts, total: 999 } } } });
    expect((await a.call('ft_verifyInventoryDocument_v1', { document: t2 }, who)).data).toMatchObject({ ok: false, code: 'RECORD_INVALID' });
    expect((await a.call('ft_verifyInventoryDocument_v1', { document: { ...doc, exportedAtUtc: '2020-01-01T00:00:00.000Z' } }, who)).data).toMatchObject({ ok: false, code: 'DOCUMENT_HASH_MISMATCH' });
    expect((await a.call('ft_verifyInventoryDocument_v1', { document: { ...doc, lists: { ...doc.lists, issueTypes: null } } }, who)).data.ok).toBe(false);
    for (const bad of [{}, { document: 'x' }, { document: [] }, { document: null }, { document: {}, extra: 1 }]) { const r = await a.call('ft_verifyInventoryDocument_v1', bad as never, who); expect(r.ok === false || r.data.ok === false, JSON.stringify(bad)).toBe(true); }
    expect(await a.call('ft_exportInventorySnapshot_v1', { seq: 9 }, who)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
    expect(await a.call('ft_exportInventorySnapshot_v1', { seq: 'x' }, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    // expired lists: nothing partial is exported as if complete
    for (const k of a.rt.world.kvs.rawKeys('ft:gov:v1:chunk:')) a.rt.world.kvs.rawDelete(k);
    expect(await a.call('ft_exportInventorySnapshot_v1', {}, who)).toMatchObject({ ok: false, code: 'LISTS_NOT_AVAILABLE' });
    a.transport.script = 'NOT_ADMIN';
    for (const k of ['ft_exportInventorySnapshot_v1', 'ft_verifyInventoryDocument_v1', 'ft_compareInventoryDocument_v1']) expect(await a.call(k, { document: doc }, who), k).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  }, 300000);

  it('compares another site\'s file with this site\'s latest version: ids are never matched, names on both sides are candidates only, differing sections and unreadable datasets are stated, an unverified file is never compared', async () => {
    const src = await site('tx-src', [fld('customfield_10001', 'Team'), fld('customfield_10002', 'Severity'), fld('customfield_10003', 'OnlySource')], [{ groupId: 'gs1', name: 'devs' }, { groupId: 'gs2', name: 'ops' }], [{ id: '1', name: 'Bug' }, { id: '2', name: 'Story' }]);
    const tgt = await site('tx-tgt', [fld('customfield_10001', 'Severity'), fld('customfield_10002', 'Team'), fld('customfield_10009', 'OnlyTarget')], [{ groupId: 'gt1', name: 'Devs' }], [{ id: '7', name: 'Bug' }]);
    const doc = (await src.call('ft_exportInventorySnapshot_v1', {}, who)).data.document;
    const c = await tgt.call('ft_compareInventoryDocument_v1', { document: doc }, who);
    expect(c, JSON.stringify(c).slice(0, 200)).toMatchObject({ ok: true, data: { sourceSeq: 1, targetSeq: 1 } });
    const fields = c.data.sections.find((s: any) => s.dataset === 'Custom and system fields');
    expect(fields).toMatchObject({ state: 'COMPARED', sourceCount: 3, targetCount: 3, onlyInSourceNames: 1, onlyInTargetNames: 1 });
    // same ids (customfield_10001) mean DIFFERENT objects here: the candidates pair by NAME with their own ids, never by id
    expect(fields.nameCandidates).toEqual([{ name: 'Severity', sourceIds: ['customfield_10002'], targetIds: ['customfield_10001'], label: 'NOT_EQUIVALENT_UNTIL_MAPPED' }, { name: 'Team', sourceIds: ['customfield_10001'], targetIds: ['customfield_10002'], label: 'NOT_EQUIVALENT_UNTIL_MAPPED' }]);
    expect(c.data.sections.find((s: any) => s.dataset === 'Groups (catalogue)').nameCandidates[0]).toMatchObject({ name: 'devs', label: 'NOT_EQUIVALENT_UNTIL_MAPPED' });
    expect(c.data.sections.find((s: any) => s.dataset === 'Permission schemes').state).toBe('NOT_COMPARABLE');
    expect(c.data.unknown.length).toBe(8); expect(c.data.statement).toMatch(/never matched across sites/);
    expect(JSON.stringify(c.data.display)).toMatch(/Not matched: ids are per site/);
    expect(await tgt.call('ft_compareInventoryDocument_v1', { document: { ...doc, exportedAtUtc: 'x' } }, who)).toMatchObject({ ok: false, code: 'DOCUMENT_INVALID' });
    expect(await tgt.call('ft_compareInventoryDocument_v1', { document: 5 }, who)).toMatchObject({ ok: false, code: 'DOCUMENT_INVALID' });
    const empty = makeAcceptance({ identity: 'ON' }); expect(await empty.call('ft_compareInventoryDocument_v1', { document: doc }, who)).toMatchObject({ ok: false, code: 'SNAPSHOT_NOT_FOUND' });
  }, 300000);
});
