/** R77 B12/B13/B16: migration readiness, dry-run plan and id remap through the real registry (document based, flag-gated, read only). */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { collectInventoryAll } from '../../support/runtime/inventoryHelpers.mts';
import { contentHashOf } from '../../../src/domain/enterprise/canonical';
import { ENTERPRISE_MODULES } from '../../../src/resolvers/enterprise/modules';
import { KEY_LAPSE_CLASS } from '../../../src/domain/enterprise/licenceLapsePolicy';

const who = { accountId: 'SYN_admin' };
const KEYS = ['ft_getMigrationReadiness_v1', 'ft_getMigrationPlan_v1', 'ft_getMigrationIdRemap_v1'] as const;
const fld = (id: string, name: string, type = 'string') => ({ id, name, schema: { type, custom: 'c' }, screensCount: 1 });
const rehash = (d: any) => ({ ...d, documentHash: contentHashOf({ schema: d.schema, exportedAtUtc: d.exportedAtUtc, statement: d.statement, record: d.record, lists: d.lists }) });
async function site(name: string, fields: unknown[], groups: unknown[], types: unknown[], migration?: 'OFF') {
  const a = makeAcceptance({ identity: 'ON', migration, tenant: customSpec('small', { name, users: 20, projects: 3, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never } as never);
  const j = a.rt.world.jira; j.fieldData.fields = fields; j.fieldData.groups = groups; j.fieldData.issueTypes = types;
  await collectInventoryAll(a, `tm-${name}-0001`);
  const e = await a.call('ft_exportInventorySnapshot_v1', {}, who); return { a, doc: e.data.document as any };
}

describe('migration readiness through the registry', () => {
  it('two real exports: readiness, plan and remap are consistent, read only, name based, and carry no account data', async () => {
    const s = await site('src', [fld('customfield_1', 'Team'), fld('customfield_2', 'Sprint'), fld('customfield_3', 'Risk', 'number')], [{ groupId: 'g1', name: 'devs' }, { groupId: 'g2', name: 'ops' }], [{ id: '1', name: 'Bug' }, { id: '2', name: 'Task' }]);
    const t = await site('tgt', [fld('customfield_9', 'team'), fld('customfield_8', 'Risk', 'string')], [{ groupId: 'h1', name: 'Devs' }], [{ id: '7', name: 'Bug' }]);
    const w = s.a; const req = { source: s.doc, target: t.doc };
    const r = await w.call('ft_getMigrationReadiness_v1', req, who);
    expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'ATTENTION_NEEDED' } });
    const fields = r.data.report.datasets.find((d: any) => d.dataset === 'fields');
    expect(fields.matches.items.map((m: any) => [m.sourceId, m.targetId, m.basis])).toContainEqual(['customfield_1', 'customfield_9', 'NAME_NORMALISED']);
    expect(fields.conflicts.items.map((c: any) => c.name)).toEqual(['Risk']); expect(fields.onlyInSource.items.map((x: any) => x.name)).toContain('Sprint');
    expect(r.data.report.unknown.map((u: any) => u.dataset)).toContain('Workflows'); expect(r.data.report.statement).toMatch(/not equivalent to the Jira Cloud Migration Assistant/);
    expect(JSON.stringify(r.data)).not.toMatch(/SYN_|accountId|emailAddress/);
    const p = await w.call('ft_getMigrationPlan_v1', req, who);
    expect(p.data.plan).toMatchObject({ mode: 'DRY_RUN', execution: 'NONE', writePort: 'ABSENT', status: 'PLANNED', basis: { readinessHash: r.data.report.readinessHash } });
    const m = await w.call('ft_getMigrationIdRemap_v1', { ...req, lookup: { dataset: 'fields', ids: ['customfield_1', 'customfield_3', 'customfield_2'] } }, who);
    expect(m.data.remap.lookup.map((l: any) => [l.id, l.verdict])).toEqual([['customfield_1', 'MAPPED'], ['customfield_3', 'CONFLICT'], ['customfield_2', 'UNMAPPED']]);
    expect(m.data.remap.basis.readinessHash).toBe(r.data.report.readinessHash);
    // swapping direction is a different report; the same pair is deterministic
    expect((await w.call('ft_getMigrationReadiness_v1', req, who)).data.report.readinessHash).toBe(r.data.report.readinessHash);
    expect((await w.call('ft_getMigrationReadiness_v1', { source: t.doc, target: s.doc }, who)).data.report.readinessHash).not.toBe(r.data.report.readinessHash);
    // installation isolation: the answer depends only on the two documents; the same request on another installation gives the same report
    expect((await t.a.call('ft_getMigrationReadiness_v1', req, who)).data.report.readinessHash).toBe(r.data.report.readinessHash);
    // no write: the stored inventory is untouched by the three reads (no key written)
    const before = JSON.stringify(w.rt.world.kvs.rawKeys('')); for (const k of KEYS) await w.call(k, req, who); expect(JSON.stringify(w.rt.world.kvs.rawKeys(''))).toBe(before);
    // hostile input
    const tamper = rehash({ ...s.doc, lists: { ...s.doc.lists, fields: [{ ...s.doc.lists.fields[0], n: 'Changed' }, ...s.doc.lists.fields.slice(1)] } });
    for (const k of KEYS) {
      expect(await w.call(k, { source: tamper, target: t.doc }, who), k).toMatchObject({ ok: false, code: 'DOCUMENT_INVALID', reasons: ['SOURCE:LIST_HASH_MISMATCH'] });
      expect(await w.call(k, { source: s.doc, target: { ...t.doc, schema: 'ft.inventory-export@2' } }, who), k).toMatchObject({ ok: false, code: 'DOCUMENT_INVALID', reasons: ['TARGET:DOCUMENT_SHAPE_INVALID'] });
      expect(await w.call(k, { source: s.doc, target: s.doc }, who), k).toMatchObject({ ok: false, code: 'SOURCE_AND_TARGET_IDENTICAL' });
      for (const b of [{}, { source: s.doc }, { source: 'x', target: [] }, { source: null, target: t.doc }, { ...req, extra: 1 }]) expect((await w.call(k, b as never, who)).ok, `${k} ${JSON.stringify(b).slice(0, 40)}`).toBe(false);
    }
    const huge = { ...t.doc, lists: { ...t.doc.lists, groupCatalogue: Array.from({ length: 200_000 }, (_, i) => ({ i: String(i), n: `g${i}`.repeat(10) })) } };
    expect(await w.call('ft_getMigrationReadiness_v1', { source: s.doc, target: huge }, who)).toMatchObject({ ok: false, code: 'PAYLOAD_TOO_LARGE', reasons: ['LIMIT_4194304_BYTES_BOTH_FILES']  });
    for (const bad of [{ dataset: 'nope', ids: ['a'] }, { dataset: 'fields', ids: [] }, { dataset: 'fields', ids: Array.from({ length: 101 }, (_, i) => `i${i}`) }, { dataset: 'fields', ids: [1] }, { dataset: 'fields', ids: ['a'], x: 1 }, 'x'])
      expect(await w.call('ft_getMigrationIdRemap_v1', { ...req, lookup: bad as never }, who), JSON.stringify(bad).slice(0, 40)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    // not an administrator: refused before any computation
    w.transport.script = 'NOT_ADMIN';
    for (const k of KEYS) expect(await w.call(k, req, who), k).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  }, 300000);

  it('flag OFF: every key answers DISABLED and computes nothing', async () => {
    const s = await site('off', [fld('customfield_1', 'Team')], [], [], 'OFF'); const t = await site('off2', [fld('customfield_2', 'Team')], [], [], 'OFF');
    for (const k of KEYS) expect(await s.a.call(k, { source: s.doc, target: t.doc }, who), k).toMatchObject({ ok: true, data: { status: 'DISABLED', reason: 'FLAG_OFF' } });
    for (const k of KEYS) expect(await s.a.call(k, { garbage: true } as never, who), k).toMatchObject({ ok: true, data: { status: 'DISABLED' } });   // nothing is parsed while OFF
  }, 300000);

  it('registration: three ADMIN VIEW_EVIDENCE keys, lapse class EVIDENCE_VERIFICATION, in the registry', () => {
    const m = ENTERPRISE_MODULES.find((x) => x.name === 'migration')!; expect(Object.keys(m.resolvers).sort()).toEqual([...KEYS].sort());
    for (const k of KEYS) { expect(m.classification[k]).toMatchObject({ class: 'ADMIN', capability: 'VIEW_EVIDENCE' }); expect(KEY_LAPSE_CLASS[k]).toBe('EVIDENCE_VERIFICATION'); }
  });
});
