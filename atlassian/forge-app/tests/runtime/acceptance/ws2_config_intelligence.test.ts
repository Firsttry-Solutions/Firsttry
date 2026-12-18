// @vitest-environment jsdom
/** R77 WS2: configuration intelligence through the registered runtime (fake Jira, no network). CFG-CMP freshness + health rules ride on ft_compareExtendedDatasets_v1 (flag ENTERPRISE_CONFIG_COMPARISON, default OFF);
 * XP16 equivalence plan rides on ft_getMigrationPlan_v1 (flag ENTERPRISE_MIGRATION_READINESS). BRANCH_PROVEN only: hosted behaviour UNVERIFIED. */
import { describe, it, expect, afterEach } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { collectInventoryAll } from '../../support/runtime/inventoryHelpers.mts';
import { contentHashOf } from '../../../src/domain/enterprise/canonical';
import { renderReview } from '../../../src/gadget-ui/src/components/ReviewPanel';

const who = { accountId: 'SYN_admin' };
const save = process.env.ENTERPRISE_EXTENDED_DATASETS;
afterEach(() => { if (save === undefined) delete process.env.ENTERPRISE_EXTENDED_DATASETS; else process.env.ENTERPRISE_EXTENDED_DATASETS = save; });
const wf = (id: string, name: string, transitions = 1) => ({ id, name, scope: { type: 'GLOBAL' }, statuses: [{}], transitions: Array.from({ length: transitions }, () => ({})) });
const fresh = () => { process.env.ENTERPRISE_EXTENDED_DATASETS = 'true'; return makeAcceptance({ identity: 'ON', extraEnv: { ENTERPRISE_CONFIG_COMPARISON: 'ON' }, tenant: customSpec('small', { name: 'ws2', users: 10, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never } as never); };
const collect = (a: ReturnType<typeof fresh>, ds = ['workflows']) => a.call('ft_collectExtendedDatasets_v1', { datasets: ds }, who);

describe('CFG-CMP freshness and health rules through the registry', () => {
  it('after two captures: comparison, freshness FRESH and health rules are returned; displays are renderable by the shared panel; unread datasets are named; nothing is written', async () => {
    const a = fresh(); const j = a.rt.world.jira; j.extended.scopeGranted = true; j.extended.lists.workflows = [wf('w1', 'Flow'), wf('w2', 'flow', 0)];
    await collect(a); j.extended.lists.workflows = [wf('w1', 'Flow'), wf('w2', 'flow', 0), wf('w3', 'New')]; await collect(a);
    const before = JSON.stringify(a.rt.world.kvs.rawKeys(''));
    const r = await a.call('ft_compareExtendedDatasets_v1', {}, who); expect(r.ok, JSON.stringify(r).slice(0, 300)).toBe(true);
    expect(r.data.freshness).toMatchObject({ state: 'FRESH', stale: [], unknown: [] }); expect(r.data.comparison.datasets.find((d: any) => d.id === 'workflows')).toMatchObject({ status: 'COMPARED', counts: { added: 1, removed: 0, changed: 0 } });
    const rules = r.data.healthRules.rules; const by = (id: string) => rules.find((x: any) => x.ruleId === id);
    expect(by('HR-DUP-WORKFLOW-NAME')).toMatchObject({ state: 'FINDING', total: 2 }); expect(by('HR-WORKFLOW-NO-TRANSITIONS')).toMatchObject({ state: 'FINDING', items: [{ id: 'w2' }] });
    expect(by('HR-DUP-SCREEN-NAME')).toMatchObject({ state: 'UNKNOWN', unread: [{ dataset: 'screens', state: 'MISSING' }] });   // never collected: unknown, not clean
    expect(by('HR-CONFIG-DRIFT-VOLUME').state).toBe('NO_FINDING_IN_READ_DATA'); expect(by('HR-CONFIG-DRIFT-VOLUME').unread.length).toBeGreaterThan(5);   // 9 datasets not compared are named
    expect(r.data.healthRules.unreadDatasets.map((u: any) => u.dataset)).toEqual(expect.arrayContaining(['Screens', 'Licence and application roles', 'Issue data']));
    for (const d of [r.data.display, r.data.healthDisplay]) { document.body.innerHTML = ''; expect(renderReview(d), d.id).not.toBeNull(); }
    expect(JSON.stringify(a.rt.world.kvs.rawKeys(''))).toBe(before);
    expect(JSON.stringify(r.data)).not.toMatch(/SYN_|accountId|emailAddress/);
  });
  it('STALE: after the clock moves past the limit the freshness is STALE and the display says so', async () => {
    const a = fresh(); const j = a.rt.world.jira; j.extended.scopeGranted = true; j.extended.lists.workflows = [wf('w1', 'A')];
    await collect(a); await collect(a); await a.rt.world.advance(9 * 86_400_000);
    const r = await a.call('ft_compareExtendedDatasets_v1', { datasets: ['workflows'] }, who);
    expect(r.data.freshness).toMatchObject({ state: 'STALE', stale: [{ id: 'workflows', ageDays: 9 }] }); expect(JSON.stringify(r.data.display)).toMatch(/current capture is 9 days old/);
  });
  it('NEGATIVE: permission lost after good captures: rules over that dataset are UNKNOWN (never clean), the comparison NOT_COMPARABLE; flag OFF keeps the DISABLED answer without rules', async () => {
    const a = fresh(); const j = a.rt.world.jira; j.extended.scopeGranted = true; j.extended.lists.workflows = [wf('w1', 'A')];
    await collect(a); await collect(a); j.extended.scopeGranted = false; await collect(a);
    const r = await a.call('ft_compareExtendedDatasets_v1', { datasets: ['workflows'] }, who);
    expect(r.data.status).toBe('NOTHING_COMPARABLE'); expect(r.data.healthRules.rules.find((x: any) => x.ruleId === 'HR-DUP-WORKFLOW-NAME')).toMatchObject({ state: 'UNKNOWN', unread: [{ dataset: 'workflows', state: 'NOT_PERMITTED' }] });
    expect(r.data.healthRules.rules.find((x: any) => x.ruleId === 'HR-CONFIG-DRIFT-VOLUME')).toMatchObject({ state: 'NOT_COMPARABLE', reason: 'NO_DATASET_COMPARED' });
    const off = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'off', users: 5, projects: 1, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never } as never);
    expect((await off.call('ft_compareExtendedDatasets_v1', {}, who)).data).toEqual({ status: 'DISABLED', reason: 'FLAG_OFF' });
  });
  it('NEGATIVE: the rules read the requesting installation only (tenant isolation) and refuse a non-administrator', async () => {
    const a = fresh(); const b = fresh(); a.rt.world.jira.extended.scopeGranted = true; a.rt.world.jira.extended.lists.workflows = [wf('w1', 'SecretWorkflowA')]; await collect(a); await collect(a);
    const other = await b.call('ft_compareExtendedDatasets_v1', {}, who); expect(JSON.stringify(other)).not.toContain('SecretWorkflowA'); expect(other.data.healthRules.rules.find((x: any) => x.ruleId === 'HR-DUP-WORKFLOW-NAME').state).toBe('UNKNOWN');
    a.transport.script = 'NOT_ADMIN'; expect(await a.call('ft_compareExtendedDatasets_v1', {}, who)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  });
});

const rehash = (d: any) => ({ ...d, documentHash: contentHashOf({ schema: d.schema, exportedAtUtc: d.exportedAtUtc, statement: d.statement, record: d.record, lists: d.lists }) });
const fld = (id: string, name: string, type = 'string') => ({ id, name, schema: { type, custom: 'c' }, screensCount: 1 });
async function site(name: string, fields: unknown[], groups: unknown[]) {
  const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name, users: 20, projects: 3, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never } as never);
  const j = a.rt.world.jira; j.fieldData.fields = fields; j.fieldData.groups = groups; j.fieldData.issueTypes = [{ id: '1', name: 'Bug' }];
  await collectInventoryAll(a, `ws2-${name}-0001`);
  return { a, doc: (await a.call('ft_exportInventorySnapshot_v1', {}, who)).data.document as any };
}
describe('XP16 equivalence plan through ft_getMigrationPlan_v1', () => {
  it('two verified exports: per-section candidates only, ids never matched, every unread dataset named, same pair deterministic, no write', async () => {
    const s = await site('src', [fld('customfield_1', 'Team'), fld('customfield_2', 'Sprint'), fld('customfield_3', 'Risk', 'number')], [{ groupId: 'g1', name: 'devs' }]);
    const t = await site('tgt', [fld('customfield_9', 'team'), fld('customfield_1', 'Sprint2'), fld('customfield_8', 'Risk', 'string')], [{ groupId: 'h1', name: 'Devs' }]);
    const req = { source: s.doc, target: t.doc }; const kv = JSON.stringify(s.a.rt.world.kvs.rawKeys(''));
    const r = await s.a.call('ft_getMigrationPlan_v1', req, who); expect(r.ok, JSON.stringify(r).slice(0, 300)).toBe(true);
    const e = r.data.equivalence; const fields = e.sections.find((x: any) => x.dataset === 'fields');
    expect(fields).toMatchObject({ state: 'PLANNED', equivalence: 'NOT_ESTABLISHED', counts: { candidates: 1, typeConflicts: 1, onlyInSource: 1, onlyInTarget: 1 } });
    expect(fields.candidates.items).toEqual([{ name: 'Team', sourceId: 'customfield_1', targetId: 'customfield_9', basis: 'NAME_NORMALISED', label: 'CANDIDATE_NOT_EQUIVALENT_UNTIL_MAPPED' }]);   // customfield_1 vs customfield_1 (Sprint2) is NOT matched
    expect(e.sections.find((x: any) => x.dataset === 'workflows')).toMatchObject({ state: 'NOT_COMPARABLE', reason: 'NOT_IN_DOCUMENT' });
    expect(e.unreadDatasets.map((u: any) => u.dataset)).toEqual(expect.arrayContaining(['Workflows (optional section)', 'Users and group membership', 'Project keys and project configuration']));
    expect(e.basis.readinessHash).toBe(r.data.plan.basis.readinessHash); document.body.innerHTML = ''; expect(renderReview(r.data.equivalenceDisplay)).not.toBeNull();
    expect((await s.a.call('ft_getMigrationPlan_v1', req, who)).data.equivalence.planHash).toBe(e.planHash); expect((await s.a.call('ft_getMigrationPlan_v1', { source: t.doc, target: s.doc }, who)).data.equivalence.planHash).not.toBe(e.planHash);
    expect(JSON.stringify(s.a.rt.world.kvs.rawKeys(''))).toBe(kv); expect(JSON.stringify(r.data)).not.toMatch(/SYN_|accountId|emailAddress/);
  }, 300000);
  it('HOSTILE: tampered list, tampered hash, wrong schema, oversize and identical documents are refused; an optional section with id-less items re-hashed into a valid document is NOT_COMPARABLE, never planned around', async () => {
    const s = await site('s2', [fld('customfield_1', 'Team')], [{ groupId: 'g1', name: 'devs' }]); const t = await site('t2', [fld('customfield_2', 'Team')], [{ groupId: 'h1', name: 'devs' }]);
    const tamper = rehash({ ...s.doc, lists: { ...s.doc.lists, fields: [{ ...s.doc.lists.fields[0], n: 'Changed' }] } });
    expect(await s.a.call('ft_getMigrationPlan_v1', { source: tamper, target: t.doc }, who)).toMatchObject({ ok: false, code: 'DOCUMENT_INVALID', reasons: ['SOURCE:LIST_HASH_MISMATCH'] });
    expect(await s.a.call('ft_getMigrationPlan_v1', { source: s.doc, target: { ...t.doc, documentHash: 'x'.repeat(64) } }, who)).toMatchObject({ ok: false, code: 'DOCUMENT_INVALID', reasons: ['TARGET:DOCUMENT_HASH_MISMATCH'] });
    expect(await s.a.call('ft_getMigrationPlan_v1', { source: { ...s.doc, schema: 'x' }, target: t.doc }, who)).toMatchObject({ ok: false, code: 'DOCUMENT_INVALID' });
    const huge = { ...t.doc, lists: { ...t.doc.lists, groupCatalogue: Array.from({ length: 200_000 }, (_, i) => ({ i: String(i), n: `g${i}`.repeat(10) })) } };
    expect(await s.a.call('ft_getMigrationPlan_v1', { source: s.doc, target: huge }, who)).toMatchObject({ ok: false, code: 'PAYLOAD_TOO_LARGE' });
    expect(await s.a.call('ft_getMigrationPlan_v1', { source: s.doc, target: s.doc }, who)).toMatchObject({ ok: false, code: 'SOURCE_AND_TARGET_IDENTICAL' });
    const idless = (items: unknown[]) => rehash({ ...t.doc, lists: { ...t.doc.lists, extended: { workflows: { state: 'COMPLETE', items } } } });
    const src = rehash({ ...s.doc, lists: { ...s.doc.lists, extended: { workflows: { state: 'COMPLETE', items: [{ i: 'w1', n: 'Flow' }] } } } });
    const ok = await s.a.call('ft_getMigrationPlan_v1', { source: src, target: idless([{ i: 'w9', n: 'flow' }]) }, who);
    expect(ok.data.equivalence.sections.find((x: any) => x.dataset === 'workflows')).toMatchObject({ state: 'PLANNED', counts: { candidates: 1 } });
    for (const bad of [[{ n: 'no id' }], [{ i: 'w9', n: 'flow' }, { i: '', n: 'x' }], [{ i: 'w9', n: 'flow' }, null], [{ i: 'w9', n: 'flow' }, { i: 'w9', n: 'other' }]]) {
      const r = await s.a.call('ft_getMigrationPlan_v1', { source: src, target: idless(bad) }, who);
      expect(r.data.equivalence.sections.find((x: any) => x.dataset === 'workflows'), JSON.stringify(bad)).toMatchObject({ state: 'NOT_COMPARABLE', counts: null });
      expect(r.data.equivalence.unreadDatasets.map((u: any) => u.dataset)).toContain('Workflows (optional section)');
    }
  }, 300000);
});
