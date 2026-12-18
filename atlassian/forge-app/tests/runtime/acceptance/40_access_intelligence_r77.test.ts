/**
 * R77 access intelligence through the REAL registry (central guard, authorisation, licence evidence) over a synthetic tenant and the virtual clock. Local harness proof only: NOT hosted, NOT a real Jira.
 * AI-1 effective access, AI-2 as-of, AI-3 before/after + AI-4 attribution slot, AI-5 utilisation, export, authorisation, installation isolation, licence-lapse matrix.
 */
import { describe, it, expect, vi } from 'vitest';
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec, generateTenant } from '../../support/scale/index.mts';
import { canonicalJson, sha256Hex } from '../../../src/domain/enterprise/canonical';

const who = { accountId: 'SYN_admin' };
const DAY = 86_400_000;
const spec = (name: string, over: Record<string, unknown> = {}) => customSpec('small', { name, users: 40, projects: 12, hiddenFromApp: 0, schemes: 3, shortPageRate: 0, ...over } as never);
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); }
const today = (a: any) => new Date(a.rt.ports.clock.nowMs()).toISOString().slice(0, 10);
const dayPlus = (a: any, d: number) => new Date(a.rt.ports.clock.nowMs() + d * DAY).toISOString().slice(0, 10);
const strip = (o: any) => JSON.parse(JSON.stringify(o, (k, v) => (k === 'generatedAtUtc' ? undefined : v)));
const KEYS = ['ft_getEffectiveAccess_v1', 'ft_getAccessAsOf_v1', 'ft_compareAccessConfig_v1', 'ft_getUtilisationReview_v1', 'ft_exportAccessIntelligence_v1'];

describe('AI-1 effective access', () => {
  it('NOT_AVAILABLE without a deep collection (with the not-evaluated list); then paths per lens with coverage; deterministic; never a person identifier', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('ai1', { planted: { publicProjects: 2, anyLoggedIn: 2, directUser: 1 } }) as never });
    const none = (await a.call('ft_getEffectiveAccess_v1', { lens: 'PROJECT', key: 'P000' }, who)).data;
    expect(none).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN' }); expect(none.notEvaluated.length).toBeGreaterThan(5); expect(none.display.sections[0].rows[0].state).toBe('NOT_AVAILABLE');
    await full(a, 'ai1-full-0001');
    const all = (await a.call('ft_exportAccessIntelligence_v1', { view: 'ACCESS', lens: 'GROUPS', groups: ['no-such-group-zz'] }, who)).data;
    const kinds = new Set((all.document.result.rows as any[]).map((r) => r.holderKind));
    expect(kinds.has('ANYONE')).toBe(true); expect(kinds.has('ANY_LOGGED_IN')).toBe(true); expect(kinds.has('USER_GRANTS_COUNT')).toBe(true); expect(kinds.has('GROUP_VIA_ROLE')).toBe(false);
    const proj = (await a.call('ft_getEffectiveAccess_v1', { lens: 'PROJECT', key: 'P000' }, who)).data;
    expect(proj.status).toBe('EVALUATED'); expect(proj.projectState).toBe('EVALUATED'); expect(proj.rows.length).toBeGreaterThan(0); expect(proj.coverage.projectsEvaluated).toBe(12); expect(proj.evidence.runId).toMatch(/^[0-9a-f]{64}$/);
    expect(proj.rows.every((r: any) => r.projectKey === 'P000' && r.path.length > 10)).toBe(true);
    const grp = proj.rows.find((r: any) => r.holderKind === 'GROUP_DIRECT')!.holder as string;
    const g = (await a.call('ft_getEffectiveAccess_v1', { lens: 'GROUP', group: grp.toUpperCase() }, who)).data;
    expect(g.rows.length).toBeGreaterThan(0); expect(g.rows.every((r: any) => /^GROUP_/.test(r.holderKind) && r.holder.toLowerCase() === grp.toLowerCase())).toBe(true); expect(g.matchedGroups).toEqual([grp.toLowerCase()]);
    expect(g.display.sections.some((s: any) => /Not evaluated/.test(s.heading))).toBe(true); expect(JSON.stringify(g.display)).toMatch(/Who is in these groups/);
    const again = (await a.call('ft_getEffectiveAccess_v1', { lens: 'PROJECT', key: 'P000' }, who)).data; expect(strip(again)).toEqual(strip(proj));
    const unknown = (await a.call('ft_getEffectiveAccess_v1', { lens: 'PROJECT', key: 'ZZZ99' }, who)).data;
    expect(unknown).toMatchObject({ rows: [], projectState: 'NOT_EVALUATED_IN_THIS_RUN' }); expect(JSON.stringify(unknown.display)).toMatch(/NOT a statement that nobody has access/); expect(JSON.stringify(unknown.display)).toMatch(/not an all-clear/);
    for (const d of [none, all, proj, g, unknown]) expect(JSON.stringify(d)).not.toMatch(/SYN_|accountId|"email|@[a-z]+\.[a-z]/i);
  }, 200000);

  it('pages are contiguous and complete (union equals the export), the cursor is bound to query and evidence, hostile payloads are refused', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('ai1p', { projects: 24, planted: { publicProjects: 10, anyLoggedIn: 10, directUser: 5 } }) as never });
    await full(a, 'ai1p-full-0001');
    const q = { lens: 'GROUPS', groups: ['zz-none'] };
    const exp = (await a.call('ft_exportAccessIntelligence_v1', { view: 'ACCESS', ...q }, who)).data.document.result.rows as any[];
    expect(exp.length).toBeGreaterThan(100);
    const seen: any[] = []; let cursor: string | undefined; let pages = 0;
    do { const r = (await a.call('ft_getEffectiveAccess_v1', { ...q, ...(cursor ? { cursor } : {}) }, who)).data; expect(r.rows.length).toBeLessThanOrEqual(100); seen.push(...r.rows); cursor = r.nextCursor ?? undefined; pages++; } while (cursor && pages < 50);
    expect(pages).toBeGreaterThan(1); expect(seen).toEqual(exp);
    const first = (await a.call('ft_getEffectiveAccess_v1', q, who)).data;
    const foreign = await a.call('ft_getEffectiveAccess_v1', { lens: 'GROUPS', groups: ['other'], cursor: first.nextCursor }, who); expect(foreign.data).toMatchObject({ status: 'CURSOR_REFUSED', reason: 'CURSOR_STALE_OR_FOREIGN' });
    await a.rt.world.advance(13 * 3_600_000); await full(a, 'ai1p-full-0002');   // new evidence: the old cursor must not be honoured
    expect((await a.call('ft_getEffectiveAccess_v1', { ...q, cursor: first.nextCursor }, who)).data).toMatchObject({ status: 'CURSOR_REFUSED' });
    const bad: Array<Record<string, unknown>> = [{}, { lens: 'X' }, { lens: 'PROJECT' }, { lens: 'PROJECT', key: '1bad' }, { lens: 'PROJECT', key: 'P000', groups: ['a'] }, { lens: 'GROUP' }, { lens: 'GROUP', group: '' }, { lens: 'GROUPS', groups: [] }, { lens: 'GROUPS', groups: Array.from({ length: 21 }, (_, i) => `g${i}`) }, { lens: 'GROUPS', groups: ['a\u0000'] }, { lens: 'GROUPS', groups: [1] }, { lens: 'PROJECT', key: 'P000', cursor: 7 }, { lens: 'PROJECT', key: 'P000', z: 1 }, { lens: 'PROJECT', key: 'P000', cursor: 'ac1.zz.0' }];
    for (const p of bad) { const r = await a.call('ft_getEffectiveAccess_v1', p, who); expect(r.ok === false || r.data?.status === 'CURSOR_REFUSED', JSON.stringify(p)).toBe(true); if (r.ok === false) expect(r).toMatchObject({ code: 'REQUEST_INVALID' }); }
  }, 300000);
});

describe('AI-2 point-in-time, AI-3 before/after, AI-4 attribution slot', () => {
  it('answers from the nearest retained collections with the truthful verdict for each case; never certainty without an observation', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('ai2') as never });
    const t0 = today(a);
    expect((await a.call('ft_getAccessAsOf_v1', { key: 'P000', date: t0 }, who)).data).toMatchObject({ verdict: 'NO_SNAPSHOT_IN_RETENTION', certainty: 'NONE' });
    await full(a, 'ai2-full-0001');                                                              // day 0
    await a.rt.world.advance(3 * DAY); await full(a, 'ai2-full-0002');                            // day 3, unchanged
    await a.rt.world.advance(3 * DAY);
    a.rt.world.jira.setTenant(generateTenant(spec('ai2', { planted: { publicProjects: 4, anyLoggedIn: 3, directUser: 2 } }) as never));
    await full(a, 'ai2-full-0003');                                                              // day 6, changed
    const cmp = (await a.call('ft_compareAccessConfig_v1', {}, who)).data;
    expect(cmp.status).toBe('COMPARED'); const changedKey = (cmp.items as any[]).find((i) => i.projectKey)?.projectKey as string; expect(changedKey).toMatch(/^P\d+/);
    const changed = new Set((cmp.items as any[]).map((i) => i.projectKey));
    const rowsAll = (await a.call('ft_exportAccessIntelligence_v1', { view: 'ACCESS', lens: 'GROUPS', groups: ['zz-none'] }, who)).data.document.result.rows as any[];
    const unchangedKey = rowsAll.map((r) => r.projectKey as string).find((k) => !changed.has(k))!; expect(unchangedKey).toBeTruthy();
    const ask = async (key: string, d: string) => (await a.call('ft_getAccessAsOf_v1', { key, date: d }, who)).data;
    expect(await ask(unchangedKey, dayPlus(a, -6))).toMatchObject({ verdict: 'OBSERVED_ON_DATE', certainty: 'OBSERVED' });
    const mid = await ask(unchangedKey, dayPlus(a, -4)); expect(mid.verdict).toMatch(/^BRACKETED_(UN)?CHANGED$/); expect(mid.certainty).toBe('BRACKETED'); expect(mid.gapBeforeDays).toBeGreaterThan(0); expect(mid.gapAfterDays).toBeGreaterThan(0);
    const between = await ask(changedKey, dayPlus(a, -2));
    expect(between).toMatchObject({ verdict: 'BRACKETED_CHANGED', certainty: 'BRACKETED' }); expect(between.attribution).toMatchObject({ status: 'UNKNOWN_NO_AUDIT_SOURCE', actorRef: null }); expect(JSON.stringify(between.display)).toMatch(/Who made a change: UNKNOWN/);
    expect(between.sides.before.runId).not.toBe(between.sides.after.runId); expect(between.retention).toMatchObject({ defaultDays: 90, deepRunsRetained: 3 });
    expect(await ask(changedKey, dayPlus(a, -9))).toMatchObject({ verdict: 'FIRST_OBSERVED_AFTER', certainty: 'NONE' });
    expect(await ask('QQQ', dayPlus(a, -6))).toMatchObject({ verdict: 'NOT_EVALUATED_IN_SNAPSHOT', certainty: 'NONE' });
    await a.rt.world.advance(2 * DAY);
    expect(await ask(changedKey, dayPlus(a, -1))).toMatchObject({ verdict: 'LAST_OBSERVED_BEFORE', certainty: 'LAST_KNOWN' });
    for (const bad of [{ key: 'P000', date: dayPlus(a, 3) }, { key: 'P000', date: '2026-02-30' }, { key: 'P000', date: '2026-12-10T00:00:00Z' }, { key: 'P000' }, { date: t0 }, { key: 'bad key', date: t0 }, { key: 'P000', date: t0, x: 1 }]) expect(await a.call('ft_getAccessAsOf_v1', bad, who), JSON.stringify(bad)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
  }, 400000);

  it('compares a chosen pair deterministically with direction and the attribution slot on every change; refuses unknown, equal or reversed runs and hostile offsets', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('ai3') as never });
    expect((await a.call('ft_compareAccessConfig_v1', {}, who)).data).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS' });
    await full(a, 'ai3-full-0001'); expect((await a.call('ft_compareAccessConfig_v1', {}, who)).data).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'ONLY_ONE_RUN_WITH_DEEP_DATASETS' });
    await a.rt.world.advance(13 * 3_600_000); await full(a, 'ai3-full-0002');
    const same = (await a.call('ft_compareAccessConfig_v1', {}, who)).data; expect(same).toMatchObject({ status: 'COMPARED', itemsTotal: 0, items: [] }); expect(JSON.stringify(same.display)).toMatch(/No change observed/);
    a.rt.world.jira.setTenant(generateTenant(spec('ai3', { planted: { publicProjects: 4, anyLoggedIn: 3, directUser: 2 } }) as never));
    await a.rt.world.advance(13 * 3_600_000); await full(a, 'ai3-full-0003');
    const d = (await a.call('ft_compareAccessConfig_v1', {}, who)).data;
    expect(d.status).toBe('COMPARED'); expect(d.itemsTotal).toBeGreaterThan(0); expect(d.items.some((i: any) => i.direction === 'WIDENED')).toBe(true);
    for (const i of d.items) expect(i.attribution).toMatchObject({ status: 'UNKNOWN_NO_AUDIT_SOURCE', source: 'NONE', actorRef: null, auditRecord: null });
    expect(d.attributionStatement).toMatch(/cannot say who/); expect(d.display.statement).toMatch(/Who made a change: UNKNOWN/); expect(d.window.fromUtc < d.window.toUtc).toBe(true);
    const ordered = JSON.stringify(d.items.map((i: any) => [i.projectKey, i.permission, i.entity, i.subject])); expect(strip((await a.call('ft_compareAccessConfig_v1', {}, who)).data)).toEqual(strip(d)); expect(ordered.length).toBeGreaterThan(2);
    const [r3, r2, r1] = d.runs as any[];
    const pair = (await a.call('ft_compareAccessConfig_v1', { fromRunId: r1.runId, toRunId: r3.runId }, who)).data; expect(pair.status).toBe('COMPARED'); expect(pair.from.runId).toBe(r1.runId); expect(pair.itemsTotal).toBeGreaterThanOrEqual(d.itemsTotal);
    expect(await a.call('ft_compareAccessConfig_v1', { fromRunId: r3.runId, toRunId: r1.runId }, who)).toMatchObject({ data: { status: 'RANGE_INVALID' } });
    expect((await a.call('ft_compareAccessConfig_v1', { fromRunId: 'f'.repeat(64), toRunId: r3.runId }, who)).data).toMatchObject({ status: 'RUN_NOT_FOUND' });
    expect(r2.runId).toBeTruthy();
    for (const bad of [{ fromRunId: r1.runId }, { fromRunId: r1.runId, toRunId: r1.runId }, { fromRunId: 'x', toRunId: 'y' }, { offset: 7 }, { offset: -50 }, { offset: 'a' }, { offset: 999999 }, { z: 1 }]) expect(await a.call('ft_compareAccessConfig_v1', bad, who), JSON.stringify(bad)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(JSON.stringify(d)).not.toMatch(/SYN_|accountId/);
  }, 400000);
});

describe('AI-5 utilisation, export, authorisation, isolation, lapse', () => {
  it('counts reconcile with the seeded accounts, the series is bounded and ordered, nothing about savings or identity', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('ai5') as never });
    expect((await a.call('ft_getUtilisationReview_v1', {}, who)).data.display.sections[0].rows[0].state).toBe('NOT_AVAILABLE');
    await full(a, 'ai5-full-0001'); await a.rt.world.advance(13 * 3_600_000); await full(a, 'ai5-full-0002');
    const u = (await a.call('ft_getUtilisationReview_v1', {}, who)).data;
    expect(u.series).toHaveLength(2); expect(u.series[0].collectedAtUtc < u.series[1].collectedAtUtc).toBe(true);
    const c = u.series[1].counts; expect(c.total).toBe(40); expect(c.total).toBe(c.active + c.inactive); expect(c.total).toBe(c.byType.atlassian + c.byType.customer + c.byType.app + c.byType.other);
    const h = (await a.call('ft_getHygieneView_v1', {}, who)).data; expect(h.accounts.total).toBe(c.total); expect(h.accounts.inactive).toBe(c.inactive);
    const t = JSON.stringify(u); expect(t).toMatch(/Counts reconcile/); expect(t).toMatch(/Last active \/ last login/); expect(t).not.toMatch(/SYN_|accountId|saving[s]? of|[$€£]|USD|EUR/i);
    expect(await a.call('ft_getUtilisationReview_v1', { x: 1 }, who)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
  }, 300000);

  it('export is a hash-bound document of existing evidence, audited once, and verifies; nothing to export is refused', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('ai6') as never });
    expect(await a.call('ft_exportAccessIntelligence_v1', { view: 'UTILISATION' }, who)).toMatchObject({ ok: false, code: 'NOTHING_TO_EXPORT' });
    await full(a, 'ai6-full-0001');
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const e = (await a.call('ft_exportAccessIntelligence_v1', { view: 'ACCESS', lens: 'PROJECT', key: 'P000' }, who)).data;
    const events = spy.mock.calls.map((x) => String(x[0])).filter((l) => l.includes('ACCESS_INTELLIGENCE_EXPORTED')); spy.mockRestore();
    expect(events).toHaveLength(1);
    const { contentHash, ...body } = e.document; expect(contentHash).toBe(sha256Hex(canonicalJson(body))); expect(e.text).toContain(contentHash); expect(e.document.schema).toBe('ft.access-intelligence-export@1'); expect(e.auditEventIds).toHaveLength(1);
    expect(JSON.stringify(e)).not.toMatch(/SYN_|accountId/); expect(e.text).toMatch(/not a certification and not a backup/);
    for (const bad of [{}, { view: 'X' }, { view: 'ACCESS' }, { view: 'ASOF', key: 'P000' }, { view: 'UTILISATION', z: 1 }]) expect(await a.call('ft_exportAccessIntelligence_v1', bad, who), JSON.stringify(bad)).toMatchObject({ ok: false });
  }, 200000);

  it('every key refuses a non-administrator and a call without an installation; another installation sees none of this installation\'s evidence', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('ai7') as never }); await full(a, 'ai7-full-0001');
    const b = makeAcceptance({ identity: 'ON', tenant: spec('ai7b') as never });
    const payload: Record<string, any> = { ft_getEffectiveAccess_v1: { lens: 'PROJECT', key: 'P000' }, ft_getAccessAsOf_v1: { key: 'P000', date: today(a) }, ft_compareAccessConfig_v1: {}, ft_getUtilisationReview_v1: {}, ft_exportAccessIntelligence_v1: { view: 'UTILISATION' } };
    a.transport.script = 'NOT_ADMIN'; for (const k of KEYS) expect(await a.call(k, payload[k], who), k).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
    a.transport.script = 'ADMIN'; for (const k of KEYS) expect((await a.call(k, payload[k], { ...who, cloudId: null })).ok, k).toBe(false);
    expect((await b.call('ft_getEffectiveAccess_v1', payload.ft_getEffectiveAccess_v1, who)).data).toMatchObject({ status: 'NOT_AVAILABLE' });
    expect((await b.call('ft_getUtilisationReview_v1', {}, who)).data.series).toEqual([]);
    expect((await b.call('ft_getAccessAsOf_v1', payload.ft_getAccessAsOf_v1, who)).data).toMatchObject({ verdict: 'NO_SNAPSHOT_IN_RETENTION' });
  }, 300000);

  it('licence lapse matrix: stored-evidence reads and the export answer in every licence state; none starts a collection or a Jira call', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: spec('ai8') as never }); await full(a, 'ai8-full-0001');
    const payload: Record<string, any> = { ft_getEffectiveAccess_v1: { lens: 'PROJECT', key: 'P000' }, ft_getAccessAsOf_v1: { key: 'P000', date: today(a) }, ft_compareAccessConfig_v1: {}, ft_getUtilisationReview_v1: {}, ft_exportAccessIntelligence_v1: { view: 'ACCESS', lens: 'PROJECT', key: 'P000' } };
    const jiraBefore = JSON.stringify((a.rt.world.jira as any).calls?.length ?? 0);
    for (const name of ['active', 'trial', 'inactive', 'expired', 'undefined', 'malformed'] as const) for (const k of KEYS) {
      const r = await a.call(k, payload[k], { ...who, license: LICENSE[name] });
      expect(r.ok, `${name} ${k} ${JSON.stringify(r).slice(0, 160)}`).toBe(true);
    }
    expect(JSON.stringify((a.rt.world.jira as any).calls?.length ?? 0)).toBe(jiraBefore);
  }, 300000);
});
