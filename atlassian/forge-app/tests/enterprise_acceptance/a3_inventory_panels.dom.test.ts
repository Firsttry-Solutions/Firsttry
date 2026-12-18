// @vitest-environment jsdom
/**
 * R77 A3 + B2 (matrix XP02; pain points P04, P06): DOM tests of the inventory screens (stored versions, two-version comparison, exported-file check) driven through the REAL enterprise registry
 * (central guard, administrator probe, licence evidence, handlers, in-memory KVS). The gadget's invoke adds the same `ui_req_id` / `correlation_id` envelope the shipped safeInvoke adds.
 * Harness proof (LOCALLY_REACHABLE / CI_PROVEN class): NOT hosted and NOT a real Jira iframe.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { collectInventoryAll } from '../support/runtime/inventoryHelpers.mts';
import { mountInventoryPanel } from '../../src/gadget-ui/src/governance/inventoryPanel';
import { mountGovernanceAdmin } from '../../src/gadget-ui/src/governance';
import { KEY_LAPSE_CLASS } from '../../src/domain/enterprise/licenceLapsePolicy';
import { ENTERPRISE_MODULES } from '../../src/resolvers/enterprise/modules';

const who = { accountId: 'SYN_admin' };
const flush = async () => { for (let i = 0; i < 30; i++) { await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); } };
const fld = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, name, schema: { type: 'string', custom: 'x' }, isLocked: false, screensCount: 2, contextsCount: 1, lastUsed: { type: 'NO_INFORMATION' }, ...over });
type A = ReturnType<typeof makeAcceptance>;
const fresh = (name: string): A => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name, users: 20, projects: 3, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
const q = <T extends Element = HTMLElement>(root: ParentNode, sel: string): T => { const e = root.querySelector<T>(sel); if (!e) throw new Error(`missing ${sel}`); return e; };
const click = async (e: Element) => { (e as HTMLElement).click(); await flush(); };

/** The gadget's invoke bound to one site: adds the shipped envelope, records every call. */
function bind(a: A) {
  const v = { probe: 'ADMIN' as 'ADMIN' | 'NOT_ADMIN', license: LICENSE.active as unknown, fail: null as null | ((k: string) => boolean) };
  const calls: Array<{ key: string; payload: any }> = [];
  const invoke = async (key: string, payload: Record<string, unknown>) => {
    const p = { ...payload, ui_req_id: 'ui-test-1', correlation_id: 'corr-test-1' }; calls.push({ key, payload: p });
    if (v.fail && v.fail(key)) return { ok: false, status: 'ERROR', reason: 'Service temporarily unavailable. Please refresh.' };
    a.transport.script = v.probe; return a.call(key, p, { accountId: who.accountId, license: v.license });
  };
  return { v, calls, invoke };
}
const mount = async (a: A) => { document.body.innerHTML = ''; const h = document.createElement('div'); document.body.appendChild(h); const b = bind(a); const m = mountInventoryPanel(h, b.invoke); await flush(); return { h, m, ...b }; };
const text = (h: Element) => h.textContent || '';

let site: A, empty: A, big: A, partial: A;
let exported: any;
beforeAll(async () => {
  site = fresh('a3-main');
  const j = site.rt.world.jira;
  j.fieldData.fields = [fld('customfield_10001', 'Team'), fld('customfield_10002', 'Sprint'), fld('customfield_10003', 'Epic Link')];
  j.fieldData.groups = [{ groupId: 'g1', name: 'devs' }]; j.fieldData.issueTypes = [{ id: '1', name: 'Bug' }];
  expect((await collectInventoryAll(site, 'a3-snap-0001')).last.data).toMatchObject({ status: 'CREATED', seq: 1 });
  j.fieldData.fields = [fld('customfield_10001', 'Team renamed'), fld('customfield_10004', 'Epic Link'), fld('customfield_10005', 'Brand new')];   // 10001 renamed by id; 10003 removed + 10004 added with the same name; 10002 removed; 10005 added
  expect((await collectInventoryAll(site, 'a3-snap-0002')).last.data).toMatchObject({ status: 'CREATED', seq: 2 });
  exported = (await site.call('ft_exportInventorySnapshot_v1', { seq: 1 }, who)).data.document;
  empty = fresh('a3-empty');
  big = fresh('a3-big'); const jb = big.rt.world.jira; jb.fieldData.fields = [fld('customfield_00001', 'Base')];
  await collectInventoryAll(big, 'a3-big-0001');
  jb.fieldData.fields = [fld('customfield_00001', 'Base'), ...Array.from({ length: 130 }, (_, k) => fld(`customfield_2${String(k).padStart(4, '0')}`, `Added ${String(k).padStart(3, '0')}`))];
  expect((await collectInventoryAll(big, 'a3-big-0002')).last.data).toMatchObject({ status: 'CREATED', seq: 2, fieldsState: 'COMPLETE' });
  partial = fresh('a3-partial'); const jp = partial.rt.world.jira; jp.fieldData.fields = [fld('customfield_1', 'A')]; await collectInventoryAll(partial, 'a3-par-0001');
  jp.fieldData.fields = Array.from({ length: 120 }, (_, k) => fld(`customfield_3${String(k).padStart(4, '0')}`, `F${k}`)); jp.fieldData.failAfterPages = 1; await collectInventoryAll(partial, 'a3-par-0002');
}, 240000);

describe('stored versions list', () => {
  it('shows EMPTY with no versions (comparison disabled), then the stored versions oldest first with the loading state first', async () => {
    const e = await mount(empty); expect(q(e.h, '[data-ft-inv-list] [data-ft-state="EMPTY"]').textContent).toMatch(/Nothing here yet/);
    expect(q<HTMLButtonElement>(e.h, '[data-ft-inv-compare]').disabled).toBe(true); expect(text(q(e.h, '[data-ft-inv-result]'))).toMatch(/at least two/);
    const s = await mount(site); const rows = [...s.h.querySelectorAll('[data-ft-inv-version]')].map((r) => r.getAttribute('data-ft-inv-version')); expect(rows).toEqual(['1', '2']);
    expect(s.calls.filter((c) => c.key === 'ft_listInventorySnapshots_v1')).toHaveLength(1); expect(text(s.h)).not.toMatch(/SYN_|accountId/);
  });
  it('mounts through mountGovernanceAdmin in its own host', async () => {
    document.body.innerHTML = ''; const h = document.createElement('div'); document.body.appendChild(h); const b = bind(site); mountGovernanceAdmin(h, b.invoke); await flush();
    expect(h.querySelector('#ft-inventory-compare-mount[data-ft-inventory-panel]')).toBeTruthy(); expect(b.calls.some((c) => c.key === 'ft_listInventorySnapshots_v1')).toBe(true);
  });
  it('shows UNAUTHORISED for a non-administrator, ERROR with a working retry for a transient failure, and never shows a refusal as an empty list', async () => {
    const s = await mount(site); s.v.probe = 'NOT_ADMIN'; s.m.reload(); await flush();
    const un = q(s.h, '[data-ft-inv-list] [data-ft-state]'); expect(un.getAttribute('data-ft-state')).toBe('UNAUTHORISED'); expect(un.textContent).toMatch(/administrator/i); expect(s.h.querySelector('[data-ft-inv-version]')).toBeNull();
    s.v.probe = 'ADMIN'; s.v.fail = () => true; s.m.reload(); await flush();
    expect(q(s.h, '[data-ft-inv-list] [data-ft-state]').getAttribute('data-ft-state')).toBe('ERROR'); s.v.fail = null; await click(q(s.h, '[data-ft-inv-list] button')); expect(s.h.querySelectorAll('[data-ft-inv-version]').length).toBe(2);
  });
  it('shows PARTIAL (not an empty list) when versions cannot be listed completely is surfaced from the server flags', async () => {
    const s = await mount(site); const orig = s.invoke;
    const host = document.createElement('div'); document.body.appendChild(host); mountInventoryPanel(host, async (k, p) => { const r = await orig(k, p); return k === 'ft_listInventorySnapshots_v1' ? { ...r, data: { ...r.data, truncated: true, invalidEntries: 2 } } : r; }); await flush();
    const part = q(host, '[data-ft-state="PARTIAL"]'); expect(part.textContent).toMatch(/cut off/); expect(part.textContent).toMatch(/2 stored version/);
  });
});

describe('two-version comparison', () => {
  it('compares versions: rename by id, same-name candidate, removed, added, NOT_COMPARABLE sections named, disclosures shown', async () => {
    const s = await mount(site); await click(q(s.h, '[data-ft-inv-compare]'));
    const res = q(s.h, '[data-ft-inv-result]'); const fields = q(res, '[data-ft-inv-section="fields"]'); const t = text(fields);
    expect(t).toMatch(/Changed: customfield_10001 \(renamed: same id, new name\)/); expect(t).toMatch(/Removed: Epic Link \[customfield_10003\]/); expect(t).toMatch(/Added: Epic Link \[customfield_10004\]/); expect(t).toMatch(/Epic Link: removed customfield_10003 \/ added customfield_10004/);
    expect(t).toMatch(/Removed: Sprint \[customfield_10002\]/); expect(t).toMatch(/Added: Brand new \[customfield_10005\]/); expect(t).toMatch(/can be a different object/);
    expect(text(q(fields, '[data-ft-inv-counts]'))).toMatch(/\d+ added, \d+ removed, 1 changed \(1 renamed by id, 1 same-name/);
    expect(res.querySelectorAll('[data-ft-inv-section]').length).toBe(6); expect(text(q(res, '[data-ft-inv-statement]'))).toMatch(/who changed anything is not known/);
    const ne = q(res, '[data-ft-inv-not-evaluated]'); expect(ne.textContent).toMatch(/Old and new attribute values/); expect(ne.textContent).toMatch(/Who made a change/);
    const call = s.calls.find((c) => c.key === 'ft_diffInventory_v1')!; expect(call.payload).toMatchObject({ fromSeq: 1, toSeq: 2, limit: 50 }); expect(text(res)).not.toMatch(/SYN_|accountId/);
  });
  it('says "Not compared" for a section that was not complete on a side, never an empty change list', async () => {
    const s = await mount(partial); await click(q(s.h, '[data-ft-inv-compare]'));
    const f = q(s.h, '[data-ft-inv-section="fields"]'); expect(f.getAttribute('data-ft-state')).toBe('NOT_COMPARABLE'); expect(f.textContent).toMatch(/Not compared: FIELDS_NOT_COMPLETE_ON_TO_SIDE.*No change is inferred/);
  }, 60000);
  it('bounds the summary and pages the full list deterministically: 50 + 50 + 31 entries, no duplicates, in id order, then "End of list"', async () => {
    const s = await mount(big); await click(q(s.h, '[data-ft-inv-compare]'));
    const res = q(s.h, '[data-ft-inv-result]'); expect(q(res, '[data-ft-state="PARTIAL"]').textContent).toMatch(/1 section/); const sec = q(res, '[data-ft-inv-section="fields"]');
    expect(text(q(sec, '[data-ft-inv-counts]'))).toMatch(/130 added/); expect(sec.querySelectorAll('li').length).toBeLessThanOrEqual(50);
    await click(q(sec, '[data-ft-inv-open-all="fields"]')); const list = () => [...sec.querySelectorAll('[data-ft-inv-page-list="fields"] li')].map((l) => l.textContent || '');
    expect(list().length).toBe(50); await click(q(sec, '[data-ft-inv-next="fields"]')); expect(list().length).toBe(100); await click(q(sec, '[data-ft-inv-next="fields"]')); expect(list().length).toBe(130);
    expect(sec.querySelector('[data-ft-inv-next]')).toBeNull(); expect(sec.querySelector('[data-ft-inv-end="fields"]')).toBeTruthy();
    const ids = list().map((l) => /\[(customfield_\d+)\]/.exec(l)![1]); expect(new Set(ids).size).toBe(130); expect(ids.slice(0, 130)).toEqual([...ids].sort());
    const paged = s.calls.filter((c) => c.key === 'ft_diffInventory_v1' && c.payload.section); expect(paged.map((c) => c.payload.cursor)).toEqual(['c1.0', 'c1.50', 'c1.100']);
    expect(Math.max(...s.calls.map((c) => JSON.stringify(c.payload).length))).toBeLessThan(1000);
  }, 60000);
  it('shows STALE (and reloads the list) when a picked version is no longer stored, and refuses a bad range before any call', async () => {
    const s = await mount(site); const to = q<HTMLSelectElement>(s.h, '[data-ft-inv-to]'); const o = document.createElement('option'); o.value = '9'; o.textContent = 'Version 9'; to.appendChild(o); to.value = '9';
    await click(q(s.h, '[data-ft-inv-compare]')); expect(q(s.h, '[data-ft-inv-result] [data-ft-state]').getAttribute('data-ft-state')).toBe('STALE');
    q<HTMLSelectElement>(s.h, '[data-ft-inv-from]').value = '2'; q<HTMLSelectElement>(s.h, '[data-ft-inv-to]').value = '1'; const before = s.calls.filter((c) => c.key === 'ft_diffInventory_v1').length;
    await click(q(s.h, '[data-ft-inv-compare]')); expect(q(s.h, '[data-ft-inv-result] [data-ft-state]').getAttribute('data-ft-state')).toBe('ERROR'); expect(s.calls.filter((c) => c.key === 'ft_diffInventory_v1').length).toBe(before);
  });
  it('shows UNAUTHORISED for a non-administrator and ERROR + retry for a transient failure; installation isolation: each site shows only its own versions', async () => {
    const s = await mount(site); s.v.probe = 'NOT_ADMIN'; await click(q(s.h, '[data-ft-inv-compare]')); expect(q(s.h, '[data-ft-inv-result] [data-ft-state]').getAttribute('data-ft-state')).toBe('UNAUTHORISED');
    s.v.probe = 'ADMIN'; s.v.fail = (k) => k === 'ft_diffInventory_v1'; await click(q(s.h, '[data-ft-inv-compare]')); expect(q(s.h, '[data-ft-inv-result] [data-ft-state]').getAttribute('data-ft-state')).toBe('ERROR');
    s.v.fail = null; await click(q(s.h, '[data-ft-inv-result] button')); expect(s.h.querySelector('[data-ft-inv-section="fields"]')).toBeTruthy();
    const b = await mount(big); expect([...b.h.querySelectorAll('[data-ft-inv-version]')].length).toBe(2); expect(text(b.h)).not.toMatch(/Team renamed/);
  });
});

describe('exported-file check', () => {
  const choose = (h: Element, f: File) => { Object.defineProperty(q(h, '[data-ft-inv-file]'), 'files', { value: [f], configurable: true }); };
  const asFile = (o: unknown, name = 'inv.json') => new File([typeof o === 'string' ? o : JSON.stringify(o)], name, { type: 'application/json' });
  it('passes an intact export and says which stored version it equals; says so (not an error) when it matches none; fails a tampered file in words', async () => {
    const s = await mount(site); choose(s.h, asFile(exported)); await click(q(s.h, '[data-ft-inv-check]'));
    const out = q(s.h, '[data-ft-inv-check-result]'); expect(out.textContent).toMatch(/Check passed/); expect(q(out, '[data-ft-inv-match]').textContent).toMatch(/matches stored version 1/); expect(out.textContent).not.toMatch(/SYN_|accountId/);
    const other = await mount(empty); choose(other.h, asFile(exported)); await click(q(other.h, '[data-ft-inv-check]')); expect(text(q(other.h, '[data-ft-inv-check-result]'))).toMatch(/Check passed[\s\S]*does not match any version stored on this site/);
    const bad = { ...exported, exportedAtUtc: '2020-01-01T00:00:00.000Z' }; choose(s.h, asFile(bad)); await click(q(s.h, '[data-ft-inv-check]'));
    const f = q(s.h, '[data-ft-inv-check-result] [data-ft-state="VERIFY_FAILED"]'); expect(f.textContent).toMatch(/changed after it was exported/); expect(f.textContent).toMatch(/Do not rely on this file/);
  });
  it('hostile input: not JSON, wrong shape, oversize and no file never produce a pass; not-JSON and oversize are not sent', async () => {
    const s = await mount(site); const n = () => s.calls.filter((c) => c.key === 'ft_verifyInventoryDocument_v1').length;
    await click(q(s.h, '[data-ft-inv-check]')); expect(text(q(s.h, '[data-ft-inv-check-result]'))).toMatch(/Choose a file first/); expect(n()).toBe(0);
    choose(s.h, asFile('{not json')); await click(q(s.h, '[data-ft-inv-check]')); expect(text(q(s.h, '[data-ft-inv-check-result]'))).toMatch(/not valid JSON.*Nothing was sent/); expect(n()).toBe(0);
    const big5 = asFile('{}'); Object.defineProperty(big5, 'size', { value: 5 * 1024 * 1024 }); choose(s.h, big5); await click(q(s.h, '[data-ft-inv-check]')); expect(text(q(s.h, '[data-ft-inv-check-result]'))).toMatch(/4 MB limit/); expect(n()).toBe(0);
    for (const hostile of [{}, [], 'x', null, { schema: 'ft.inventory-export@1' }, { ...exported, lists: null }, { ...exported, record: { kind: 'POLICY_EVAL' } }, { __proto__: { x: 1 }, a: '<img src=x onerror=alert(1)>' }]) {
      choose(s.h, asFile(hostile as unknown)); await click(q(s.h, '[data-ft-inv-check]')); const o = q(s.h, '[data-ft-inv-check-result]'); expect(o.textContent, JSON.stringify(hostile)).not.toMatch(/Check passed/); expect(o.querySelector('img')).toBeNull();
    }
  });
  it('shows UNAUTHORISED for a non-administrator and ERROR + retry for a transient failure; the button cannot be double-pressed in flight', async () => {
    const s = await mount(site); choose(s.h, asFile(exported)); s.v.probe = 'NOT_ADMIN'; await click(q(s.h, '[data-ft-inv-check]')); expect(q(s.h, '[data-ft-inv-check-result] [data-ft-state]').getAttribute('data-ft-state')).toBe('UNAUTHORISED');
    s.v.probe = 'ADMIN'; s.v.fail = () => true; await click(q(s.h, '[data-ft-inv-check]')); expect(q(s.h, '[data-ft-inv-check-result] [data-ft-state]').getAttribute('data-ft-state')).toBe('ERROR');
    s.v.fail = null; await click(q(s.h, '[data-ft-inv-check-result] button')); expect(text(q(s.h, '[data-ft-inv-check-result]'))).toMatch(/Check passed/);
    const btn = q<HTMLButtonElement>(s.h, '[data-ft-inv-check]'); const before = s.calls.filter((c) => c.key === 'ft_verifyInventoryDocument_v1').length; btn.click(); expect(btn.disabled).toBe(true); btn.click(); await flush(); expect(s.calls.filter((c) => c.key === 'ft_verifyInventoryDocument_v1').length).toBe(before + 1);
  });
});

describe('licence lapse matrix and classification (free floor): stored-evidence reads stay available in every licence state', () => {
  it('the three keys are ADMIN-class reads with lapse classes EVIDENCE_ACCESS / EVIDENCE_VERIFICATION and no paid feature gate', () => {
    const inv = ENTERPRISE_MODULES.find((m) => m.name === 'inventory')!;
    for (const [k, lapse] of [['ft_listInventorySnapshots_v1', 'EVIDENCE_ACCESS'], ['ft_diffInventory_v1', 'EVIDENCE_ACCESS'], ['ft_verifyInventoryDocument_v1', 'EVIDENCE_VERIFICATION']] as const) {
      expect(inv.classification[k], k).toMatchObject({ class: 'ADMIN', capability: 'VIEW_EVIDENCE' }); expect((inv.classification[k] as { feature?: string }).feature, k).toBeUndefined(); expect(KEY_LAPSE_CLASS[k], k).toBe(lapse);
    }
  });
  it.each(['active', 'trial', 'inactive', 'expired', 'undefined', 'malformed'] as const)('licence %s: list, comparison and file check all work (never LICENSE_REQUIRED)', async (name) => {
    const s = await mount(site); s.v.license = LICENSE[name]; s.m.reload(); await flush(); expect(s.h.querySelectorAll('[data-ft-inv-version]').length).toBe(2);
    await click(q(s.h, '[data-ft-inv-compare]')); expect(s.h.querySelector('[data-ft-inv-section="fields"]'), name).toBeTruthy();
    Object.defineProperty(q(s.h, '[data-ft-inv-file]'), 'files', { value: [new File([JSON.stringify(exported)], 'x.json')], configurable: true }); await click(q(s.h, '[data-ft-inv-check]')); expect(text(q(s.h, '[data-ft-inv-check-result]')), name).toMatch(/Check passed/);
    expect(text(s.h)).not.toMatch(/subscription/i);
  });
});

describe('server contract of the bounded diff (paging validation, determinism, no PII)', () => {
  it('rejects hostile paging fields; cursor needs a section; the same request returns the identical answer; sections page independently', async () => {
    for (const bad of [{ limit: 0 }, { limit: 201 }, { limit: 1.5 }, { limit: '5' }, { section: 'nope' }, { section: 7 }, { cursor: 'c1.0' }, { section: 'fields', cursor: 'x' }, { section: 'fields', cursor: 'c1.-1' }, { section: 'fields', cursor: 'c1.99999999' }, { section: 'fields', cursor: 5 }, { extra: 1 }]) {
      const r = await big.call('ft_diffInventory_v1', { fromSeq: 1, toSeq: 2, ...bad } as never, who); expect(r, JSON.stringify(bad)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    }
    const a1 = await big.call('ft_diffInventory_v1', { fromSeq: 1, toSeq: 2, section: 'fields', limit: 7, cursor: 'c1.14' }, who), a2 = await big.call('ft_diffInventory_v1', { fromSeq: 1, toSeq: 2, section: 'fields', limit: 7, cursor: 'c1.14' }, who);
    expect(a1.ok).toBe(true); expect(JSON.stringify(a1.data)).toBe(JSON.stringify(a2.data)); expect(a1.data.page).toMatchObject({ total: 130, offset: 14, limit: 7, nextCursor: 'c1.21' }); expect(a1.data.page.items).toHaveLength(7);
    const past = await big.call('ft_diffInventory_v1', { fromSeq: 1, toSeq: 2, section: 'fields', cursor: 'c1.5000' }, who); expect(past.data.page).toMatchObject({ items: [], nextCursor: null });
    const last = await big.call('ft_diffInventory_v1', { fromSeq: 1, toSeq: 2, section: 'fields', limit: 200, cursor: 'c1.0' }, who); expect(last.data.page.items).toHaveLength(130); expect(last.data.page.nextCursor).toBeNull();
    const other = await big.call('ft_diffInventory_v1', { fromSeq: 1, toSeq: 2, section: 'issueTypes' }, who); expect(other.data.page ?? other.data).toBeTruthy();
    const summary = await big.call('ft_diffInventory_v1', { fromSeq: 1, toSeq: 2, limit: 10 }, who); expect(summary.data.fields.added).toHaveLength(10); expect(summary.data.fields).toMatchObject({ truncated: true, nextCursor: 'c1.0', counts: { added: 130 } });
    expect(summary.data.paging.truncatedSections).toEqual(['fields']); expect(JSON.stringify(summary.data)).not.toMatch(/SYN_|accountId|@/); expect(summary.data.notEvaluated.length).toBeGreaterThan(3);
    expect(JSON.stringify(summary.data).length).toBeLessThan(200_000);
  });
  it('is still refused for a non-administrator and for a stranger installation request shape', async () => {
    big.transport.script = 'NOT_ADMIN'; for (const p of [{ fromSeq: 1, toSeq: 2 }, { fromSeq: 1, toSeq: 2, section: 'fields' }]) expect(await big.call('ft_diffInventory_v1', p, who)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' }); big.transport.script = 'ADMIN';
  });
});

describe('semantic labels of the paged section (B2)', () => {
  it('labels a rename by stable id and a same-name removed+added pair as a LOW-confidence candidate; entries are ordered ADDED, REMOVED, CHANGED then by id', async () => {
    const r = await site.call('ft_diffInventory_v1', { fromSeq: 1, toSeq: 2, section: 'fields' }, who); expect(r.ok).toBe(true);
    const it = r.data.page.items as any[]; expect(it.map((x) => `${x.kind}:${x.id}`)).toEqual(['ADDED:customfield_10004', 'ADDED:customfield_10005', 'REMOVED:customfield_10002', 'REMOVED:customfield_10003', 'CHANGED:customfield_10001']);
    expect(it[0].possibleRecreation).toEqual({ counterpartIds: ['customfield_10003'], confidence: 'LOW', label: 'NOT_EQUIVALENT_UNTIL_CONFIRMED' }); expect(it[1].possibleRecreation).toBeUndefined(); expect(it[2].possibleRecreation).toBeUndefined();
    expect(it[4]).toMatchObject({ renamed: true, changes: ['name'] }); expect(r.data.counts).toMatchObject({ added: 2, removed: 2, changed: 1, renamed: 1, possibleRecreations: 1 });
    expect(r.data.notEvaluated.map((x: any) => x.what)).toContain('Who made a change, and when between the two versions');
  });
});

describe('migration readiness from two exported files (B12; P02)', () => {
  let after: any, wide: any, partialDoc: any; let afterSite: A, wideSite: A;
  beforeAll(async () => {
    afterSite = fresh('a3-after'); const j = afterSite.rt.world.jira;
    j.fieldData.fields = [fld('customfield_90001', 'Team'), fld('customfield_90002', 'team '), fld('customfield_90003', 'Epic Link', { schema: { type: 'number', custom: 'n' } }), fld('customfield_90004', 'Extra')];
    await collectInventoryAll(afterSite, 'a3-after-0001'); after = (await afterSite.call('ft_exportInventorySnapshot_v1', {}, who)).data.document;
    wideSite = fresh('a3-wide'); wideSite.rt.world.jira.fieldData.fields = Array.from({ length: 260 }, (_, k) => fld(`customfield_5${String(k).padStart(4, '0')}`, `Wide ${String(k).padStart(3, '0')}`));
    await collectInventoryAll(wideSite, 'a3-wide-0001'); wide = (await wideSite.call('ft_exportInventorySnapshot_v1', {}, who)).data.document;
    const pe = await partial.call('ft_exportInventorySnapshot_v1', { seq: 2 }, who); partialDoc = pe.ok ? pe.data.document : null;
  }, 120000);
  const files = (h: Element, a: unknown, b: unknown) => { for (const [sel, o] of [['[data-ft-inv-mig-src]', a], ['[data-ft-inv-mig-tgt]', b]] as const) Object.defineProperty(q(h, sel), 'files', { value: [new File([typeof o === 'string' ? o : JSON.stringify(o)], 'f.json')], configurable: true }); };
  const go = async (h: Element) => { await click(q(h, '[data-ft-inv-mig-go]')); return q(h, '[data-ft-inv-mig-result]'); };

  it('reports names missing after, new after, ambiguous and type-different matches as suggestions only; ids are not matched; limitations are disclosed', async () => {
    const s = await mount(empty); files(s.h, exported, after); const out = await go(s.h); const t = text(out);
    expect(q(out, '[data-ft-inv-mig-summary]').textContent).toMatch(/name\(s\) in the "before" file are missing in the "after" file/);
    const f = q(out, '[data-ft-inv-mig-section="Custom and system fields"]'); expect(f.textContent).toMatch(/Missing in the "after" file[\s\S]*Sprint/); expect(f.textContent).toMatch(/Epic Link: same name but a different type/);
    expect(f.textContent).toMatch(/Team: several objects share this name/); expect(t).toMatch(/Suggestions only\. Ids belong to one site each and are never matched/); expect(q(out, '[data-ft-inv-mig-not-evaluated]').textContent).toMatch(/Not evaluated/);
    const call = s.calls.find((c) => c.key === 'ft_compareInventoryDocument_v1')!; expect(Object.keys(call.payload).sort()).toEqual(['correlation_id', 'document', 'targetDocument', 'ui_req_id']); expect(t).not.toMatch(/SYN_|accountId/);
    expect(s.calls.some((c) => c.key === 'ft_getInventorySnapshot_v1')).toBe(false);   // stored versions are not read in two-document mode
  });
  it('refuses an unverified file on either side (named which), non-JSON, a missing file, and an oversize pair, without comparing', async () => {
    const s = await mount(empty); const n = () => s.calls.filter((c) => c.key === 'ft_compareInventoryDocument_v1').length;
    await click(q(s.h, '[data-ft-inv-mig-go]')); expect(text(q(s.h, '[data-ft-inv-mig-result]'))).toMatch(/Choose both files/); expect(n()).toBe(0);
    files(s.h, '{nope', after); expect(text(await go(s.h))).toMatch(/not valid JSON.*Nothing was sent/); expect(n()).toBe(0);
    files(s.h, exported, { ...after, exportedAtUtc: '2020-01-01T00:00:00.000Z' }); expect(text(await go(s.h))).toMatch(/"after" file failed the check: The file was changed after it was exported/);
    files(s.h, { ...exported, exportedAtUtc: 'x' }, after); expect(text(await go(s.h))).toMatch(/"before" file failed the check/);
    const huge = new File(['{}'], 'h.json'); Object.defineProperty(huge, 'size', { value: 3 * 1024 * 1024 }); Object.defineProperty(q(s.h, '[data-ft-inv-mig-src]'), 'files', { value: [huge], configurable: true }); Object.defineProperty(q(s.h, '[data-ft-inv-mig-tgt]'), 'files', { value: [huge], configurable: true });
    const before = n(); expect(text(await go(s.h))).toMatch(/together are larger than the 4 MB limit/); expect(n()).toBe(before);
  });
  it('bounds each list at 200 with true counts, deterministic order; a section not complete on a side is NOT_COMPARABLE, never empty', async () => {
    const r = await empty.call('ft_compareInventoryDocument_v1', { document: wide, targetDocument: exported }, who); expect(r.ok, JSON.stringify(r).slice(0, 200)).toBe(true);
    const f = r.data.readiness.sections[0]; expect(f).toMatchObject({ state: 'COMPARED', sourceCount: 260, missingInTargetCount: 260 - f.matchedNames, truncated: true }); expect(f.missingInTarget).toHaveLength(200); expect(f.missingInTarget).toEqual([...f.missingInTarget].sort());
    const again = await empty.call('ft_compareInventoryDocument_v1', { document: wide, targetDocument: exported }, who); expect(JSON.stringify(again.data.readiness)).toBe(JSON.stringify(r.data.readiness)); expect(JSON.stringify(r.data).length).toBeLessThan(300_000);
    if (partialDoc) { const p = await empty.call('ft_compareInventoryDocument_v1', { document: partialDoc, targetDocument: exported }, who); expect(p.ok).toBe(true); expect(p.data.readiness.sections[0]).toMatchObject({ state: 'NOT_COMPARABLE', reason: 'SECTION_NOT_COMPLETE_ON_A_SIDE', matchedNames: 0, missingInTargetCount: 0 }); expect(p.data.readiness.summary.sectionsNotComparable).toBeGreaterThanOrEqual(1); }
  }, 60000);
  it('server contract: unknown fields, wrong types and a non-administrator are refused; the single-document call (stored newest) is unchanged and also carries the readiness; matrix of licence states keeps working', async () => {
    for (const bad of [{ document: exported, targetDocument: exported, x: 1 }, { targetDocument: exported }, { document: exported, targetDocument: 5 }, { document: exported, targetDocument: null }, { document: exported, targetDocument: { ...exported, documentHash: 'x' } }]) {
      const r = await empty.call('ft_compareInventoryDocument_v1', bad as never, who); expect(r.ok, JSON.stringify(bad).slice(0, 60)).toBe(false); expect(['REQUEST_INVALID', 'DOCUMENT_INVALID']).toContain(r.code);
    }
    const stored = await site.call('ft_compareInventoryDocument_v1', { document: after }, who); expect(stored).toMatchObject({ ok: true, data: { mode: 'STORED_NEWEST', targetSeq: 2 } }); expect(stored.data.readiness.sections).toHaveLength(5);
    for (const name of ['active', 'trial', 'inactive', 'expired', 'undefined', 'malformed'] as const) { const r = await empty.call('ft_compareInventoryDocument_v1', { document: exported, targetDocument: after }, { ...who, license: LICENSE[name] }); expect(r.ok, name).toBe(true); }
    empty.transport.script = 'NOT_ADMIN'; expect(await empty.call('ft_compareInventoryDocument_v1', { document: exported, targetDocument: after }, who)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' }); empty.transport.script = 'ADMIN';
  });
});

describe('CR-01 coverage labels and CR-08 not-a-backup statement', () => {
  it('lists COMPLETE / PARTIAL / legacy coverage per stored version; a partial read is never labelled complete', async () => {
    const s = await mount(partial); const rows = [...s.h.querySelectorAll('[data-ft-inv-version]')];
    const l = (await partial.call('ft_listInventorySnapshots_v1', {}, who)).data.snapshots as any[]; expect(l).toHaveLength(2); expect(l[1].coverage.fields).not.toBe('COMPLETE'); expect(l[1].coverageLabel).toBe('PARTIAL');
    expect(rows[1].textContent).toMatch(/Partial: at least one section/); expect(rows[1].textContent).not.toMatch(/Complete: every section/);
    for (const x of l) expect(x.coverageLabel).toBe(Object.values(x.coverage as Record<string, string>).every((v) => v === 'COMPLETE') ? 'COMPLETE' : 'PARTIAL');
    const legacy = mountInventoryPanel(document.createElement('div'), async () => ({ ok: true, data: { snapshots: [{ seq: 1, recordId: 'pev_x', contentHash: 'a'.repeat(64), createdAtUtc: '2026-01-01T00:00:00.000Z' }], invalidEntries: 0, truncated: false } })); void legacy;
    const h = document.createElement('div'); document.body.appendChild(h); mountInventoryPanel(h, async () => ({ ok: true, data: { snapshots: [{ seq: 1, recordId: 'pev_x', contentHash: 'a'.repeat(64), createdAtUtc: '2026-01-01T00:00:00.000Z' }], invalidEntries: 0, truncated: false } })); await flush();
    expect(q(h, '[data-ft-inv-version="1"]').textContent).toMatch(/Coverage not recorded.*not proven complete/);
  });
  it('states that a file is not a backup and offers no restore or apply capability; only read keys are ever invoked', async () => {
    const s = await mount(site); expect(text(s.h)).toMatch(/not a backup[\s\S]*cannot recreate configuration, automation or app data[\s\S]*no way to apply it to Jira/);
    expect([...s.h.querySelectorAll('button')].map((b) => b.textContent).join(' ')).not.toMatch(/restore|rollback|apply|import|deploy|delete/i);
    await click(q(s.h, '[data-ft-inv-compare]')); Object.defineProperty(q(s.h, '[data-ft-inv-file]'), 'files', { value: [new File([JSON.stringify(exported)], 'x.json')], configurable: true }); await click(q(s.h, '[data-ft-inv-check]'));
    expect([...new Set(s.calls.map((c) => c.key))].sort()).toEqual(['ft_diffInventory_v1', 'ft_listInventorySnapshots_v1', 'ft_verifyInventoryDocument_v1']);
  });
});

describe('CR-04 where is this group used (read-only, honest coverage)', () => {
  let g: A; let groupName = '';
  beforeAll(async () => {
    g = fresh('a3-group'); let r: any; for (let i = 0; i < 60; i++) { r = await g.call('ft_startCollectionJob_v1', { clientRequestId: 'a3-grp-0001', collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await g.rt.world.advance(30_000); }
    const v = await g.call('ft_getDependencyImpact_v1', {}, who); groupName = v.data.view?.groups?.[0]?.name ?? '';
  }, 120000);
  it('lists the scanned surface with counts that match the dependency view, names every surface that is not scanned, and never writes', async () => {
    expect(groupName, 'fixture has a group grant').not.toBe('');
    const view = (await g.call('ft_getDependencyImpact_v1', {}, who)).data.view.groups.find((x: any) => x.name === groupName);
    const s = await mount(g); (q(s.h, '[data-ft-inv-group-name]') as HTMLInputElement).value = groupName; await click(q(s.h, '[data-ft-inv-group-go]'));
    const out = q(s.h, '[data-ft-inv-group-result]'); const sf = q(out, '[data-ft-inv-surface]'); expect(sf.getAttribute('data-ft-state')).toBe('READY');
    expect(sf.textContent).toContain(`across `); const projects = new Set([...sf.querySelectorAll('li')].map((l) => /project (\S+)/.exec(l.textContent || '')![1])); expect(projects.size).toBe(view.projectCount);
    expect(out.textContent).toMatch(/Not scanned \(1 of 9 known places were scanned\)/); for (const n of ['Project role actors', 'Filters and dashboards shared with the group', 'Issue security schemes', 'Automation rules']) expect(out.textContent).toContain(n);
    expect(q(out, '[data-ft-inv-group-statement]').textContent).toMatch(/may still be used on a surface that is not scanned/); expect(s.calls.filter((c) => c.key === 'ft_getDependencyImpact_v1')[0].payload).toMatchObject({ kind: 'GROUP', name: groupName });
    expect(s.calls.every((c) => /^ft_(list|get)/.test(c.key))).toBe(true); expect(text(out)).not.toMatch(/SYN_|accountId/);
  });
  it('an unknown group is EMPTY with the caveat (never "unused"); incomplete evaluation is flagged; hostile names are refused or inert; no collection is UNAVAILABLE; non-admin is UNAUTHORISED', async () => {
    const s = await mount(g); const run = async (n: string) => { (q(s.h, '[data-ft-inv-group-name]') as HTMLInputElement).value = n; await click(q(s.h, '[data-ft-inv-group-go]')); return q(s.h, '[data-ft-inv-group-result]'); };
    expect(text(await run('no-such-group'))).toMatch(/Not found on this surface\. That does not mean the group is unused elsewhere/);
    const n0 = s.calls.length; expect(text(await run('   '))).toMatch(/Enter the exact group name/); expect(text(await run('x'.repeat(257)))).toMatch(/Enter the exact group name/); expect(s.calls.length).toBe(n0);
    const o = await run('<img src=x onerror=alert(1)>'); expect(o.querySelector('img')).toBeNull();
    const none = await mount(empty); (q(none.h, '[data-ft-inv-group-name]') as HTMLInputElement).value = 'g'; await click(q(none.h, '[data-ft-inv-group-go]')); expect(q(none.h, '[data-ft-inv-group-result] [data-ft-state]').getAttribute('data-ft-state')).toBe('UNAVAILABLE');
    s.v.probe = 'NOT_ADMIN'; expect((await run(groupName)).querySelector('[data-ft-state]')!.getAttribute('data-ft-state')).toBe('UNAUTHORISED');
  });
  it('server: usage is attached only for GROUP queries, bounded, deterministic; partial evaluation marks the surface INCOMPLETE', async () => {
    g.transport.script = 'ADMIN'; const a = await g.call('ft_getDependencyImpact_v1', { kind: 'GROUP', name: groupName }, who), b = await g.call('ft_getDependencyImpact_v1', { kind: 'GROUP', name: groupName }, who); expect(JSON.stringify(a.data)).toBe(JSON.stringify(b.data));
    expect(a.data.impact.usage.surfaces[0]).toMatchObject({ state: 'OBSERVED', projectsNotEvaluated: 0 }); expect(a.data.impact.usage.surfaces[0].items.length).toBeLessThanOrEqual(100);
    const sc = await g.call('ft_getDependencyImpact_v1', { kind: 'SCHEME', name: 'x' }, who); expect(sc.ok, JSON.stringify(sc).slice(0, 200)).toBe(true); expect(sc.data.impact.usage).toBeUndefined();
    const { groupUsage } = await import('../../src/domain/enterprise/inventory/health'); const proj = (k: string, gs: string[]) => ({ key: k, name: k, style: 's', schemeId: '1', schemeName: 'S', browse: { groups: gs.map((n) => ({ name: n })), roles: [] }, administer: { groups: [], roles: [] } }) as never;
    expect(groupUsage([proj('B', ['g']), proj('A', ['g', 'h'])], 'g', 2).surfaces[0]).toMatchObject({ state: 'INCOMPLETE', count: 2, items: [{ projectKey: 'A' }, { projectKey: 'B' }] });
    expect(groupUsage([proj('A', ['G'])], 'g', 0).surfaces[0].count).toBe(0);   // exact name only: no fuzzy match is presented as usage
  });
});
