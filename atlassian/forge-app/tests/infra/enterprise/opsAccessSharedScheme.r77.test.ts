/**
 * ACCESS REMOVAL on a SHARED permission scheme (R77): the affected projects are read LIVE at proposal and again at execution and are part of the approved plan. A change of that set after approval refuses the run
 * (CONTEXT_CHANGED, nothing written); an unreadable or oversized answer refuses the proposal (unknown impact is never zero impact). Who holds access in those projects is still NOT computed. SYNTHETIC Jira; LOCAL_PROVEN only.
 */
import { describe, it, expect } from 'vitest';
import { accessRemovalEngine } from '../../../src/domain/enterprise/writes/accessRemoval';
import { MAX_SCHEME_PROJECT_PROBES, removalPathAllowed } from '../../../variants/write-access-removal/jiraAccessRemovalPort';
import { restoreWorld, GRANT_CHANGE, type RestoreWorld } from '../../support/r77/restoreWorld.mts';

const EFF = accessRemovalEngine.effectsHash;
const confirm = (v: any) => ({ planHash: v.planHash, effectsHash: EFF, actions: ['ACCESS_REMOVAL'], itemCount: v.items.length, refs: v.items.map((i: any) => i.ref) });
const inv = (w: RestoreWorld, k: string, p: Record<string, unknown>, who = 1) => w.invoke('access', `ft_opsAccess${k}_v1`, p, who);
const has = (w: RestoreWorld) => w.jira.hasGrant('10000', 'BROWSE_PROJECTS', 'group', 'temp-contractors');
async function approved(w: RestoreWorld) {
  const rec = await w.seed('ACCESS_NARROW', 'NARROW_ACCESS', GRANT_CHANGE); const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); expect(p.ok, JSON.stringify(p)).toBe(true);
  const a = await inv(w, 'Approve', { changeId: p.data.view.changeId, planHash: p.data.view.planHash, recId: rec.recId }, 2); expect(a.ok, JSON.stringify(a)).toBe(true);
  return { p, changeId: p.data.view.changeId as string, recId: rec.recId, view: a.data.view };
}
const run = (w: RestoreWorld, j: { changeId: string; recId: string; view: any }) => inv(w, 'Execute', { changeId: j.changeId, recId: j.recId, mode: 'EXECUTE', confirm: confirm(j.view) }, 2);

describe('shared permission scheme: complete affected-project analysis before and at execution', () => {
  it('the proposal records every project that uses the scheme; an unchanged set executes', async () => {
    const w = restoreWorld(); w.jira.addProject('AAA', '10000').addProject('BBB', '10000').addProject('CCC', '10001');
    const j = await approved(w); const view = JSON.stringify(j.p.data.view); expect(view).toContain('AAA'); expect(view).toContain('BBB'); expect(view).not.toContain('CCC');
    const x = await run(w, j); expect(x.ok, JSON.stringify(x)).toBe(true); expect(has(w)).toBe(false);
  });
  it('a project added to the scheme AFTER approval: the approved plan is refused, nothing is written', async () => {
    const w = restoreWorld(); w.jira.addProject('AAA', '10000'); const j = await approved(w); w.jira.addProject('NEW', '10000');
    expect(await run(w, j)).toMatchObject({ ok: false, code: 'CONTEXT_CHANGED' }); expect(w.jira.deletes).toHaveLength(0); expect(has(w)).toBe(true);
  });
  it('a project moved off the scheme after approval also invalidates the plan', async () => {
    const w = restoreWorld(); w.jira.addProject('AAA', '10000').addProject('BBB', '10000'); const j = await approved(w); w.jira.projects.set('BBB', '10001');
    expect(await run(w, j)).toMatchObject({ ok: false, code: 'CONTEXT_CHANGED' }); expect(w.jira.deletes).toHaveLength(0);
  });
  it('an unreadable project list refuses the proposal: unknown impact is not zero impact', async () => {
    const w = restoreWorld(); w.jira.addProject('AAA', '10000'); w.jira.script = (c) => (c.path.startsWith('/rest/api/3/project/search') ? { status: 500 } : undefined);
    const rec = await w.seed('ACCESS_NARROW', 'NARROW_ACCESS', GRANT_CHANGE); const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF });
    expect(p).toMatchObject({ ok: false }); expect(JSON.stringify(p)).toContain('AFFECTED_PROJECTS_UNKNOWN'); expect(w.jira.deletes).toHaveLength(0);
  });
  it('one project whose scheme cannot be read makes the whole answer unknown (never a partial list)', async () => {
    const w = restoreWorld(); w.jira.addProject('AAA', '10000').addProject('BBB', '10000'); w.jira.script = (c) => (c.path === '/rest/api/3/project/BBB/permissionscheme' ? { status: 403 } : undefined);
    const rec = await w.seed('ACCESS_NARROW', 'NARROW_ACCESS', GRANT_CHANGE); const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); expect(JSON.stringify(p)).toContain('AFFECTED_PROJECTS_UNKNOWN');
  });
  it('more projects than can be probed: refused as unknown, not truncated into a smaller set', async () => {
    const w = restoreWorld(); for (let i = 0; i <= MAX_SCHEME_PROJECT_PROBES; i++) w.jira.addProject(`P${String(i).padStart(4, '0')}`.replace(/[0-9]/g, (d) => 'ABCDEFGHIJ'[Number(d)]), '10000');
    const rec = await w.seed('ACCESS_NARROW', 'NARROW_ACCESS', GRANT_CHANGE); const p = await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }); expect(JSON.stringify(p)).toMatch(/AFFECTED_PROJECTS_UNKNOWN/); expect(JSON.stringify(p)).toMatch(/TOO_MANY_PROJECTS_TO_PROBE/);
  });
  it('the two new read paths are GET-only and exact', () => {
    expect(removalPathAllowed('GET', '/rest/api/3/project/search?startAt=0&maxResults=50')).toBe(true); expect(removalPathAllowed('GET', '/rest/api/3/project/ABC/permissionscheme')).toBe(true);
    expect(removalPathAllowed('DELETE', '/rest/api/3/project/ABC/permissionscheme')).toBe(false); expect(removalPathAllowed('GET', '/rest/api/3/project/search?startAt=0&maxResults=500')).toBe(false); expect(removalPathAllowed('GET', '/rest/api/3/project/abc/permissionscheme')).toBe(false);
  });
});

describe('project-search pagination: complete or unknown (same controls as the live-field reads)', () => {
  type Pg = { startAt: number; maxResults: number; total?: number; isLast: unknown; values: { key: string }[] };
  const KEYS = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'];
  /** a scripted project-search server: `cap` rows per page, `mutate` may corrupt a page */
  const pager = (cap: number, mutate: (pg: Pg, st: number) => Pg = (x) => x) => (c: { path: string }) => {
    const m = c.path.match(/^\/rest\/api\/3\/project\/search\?startAt=([0-9]+)&maxResults=([0-9]+)$/); if (!m) return undefined; const st = Number(m[1]); const vs = KEYS.slice(st, st + cap);
    return { status: 200, body: mutate({ startAt: st, maxResults: cap, total: KEYS.length, isLast: st + vs.length >= KEYS.length, values: vs.map((key) => ({ key })) }, st) };
  };
  async function propose(script: (c: any) => any) {
    const w = restoreWorld(); for (const k of KEYS) w.jira.addProject(k, '10000'); w.jira.script = script;
    const rec = await w.seed('ACCESS_NARROW', 'NARROW_ACCESS', GRANT_CHANGE); return { w, p: await inv(w, 'Propose', { recId: rec.recId, acknowledgeEffects: EFF }) };
  }
  const refused = (p: any) => { expect(p.ok).toBe(false); expect(JSON.stringify(p)).toContain('AFFECTED_PROJECTS_UNKNOWN'); };
  it('baseline: a well-formed multi-page answer is complete', async () => { const { p } = await propose(pager(2)); expect(p.ok, JSON.stringify(p)).toBe(true); expect(JSON.stringify(p.data.view)).toContain('EEE'); });
  it('a server that returns fewer rows than asked: the next page starts after the rows actually received (no project skipped)', async () => {
    const { p } = await propose(pager(2)); expect(p.ok, JSON.stringify(p)).toBe(true); for (const k of KEYS) expect(JSON.stringify(p.data.view)).toContain(k);
  });
  it('a page that echoes a different startAt is refused', async () => { refused((await propose(pager(2, (pg, st) => (st === 2 ? { ...pg, startAt: 0 } : pg)))).p); });
  it('an empty page that does not claim to be the last is refused', async () => { refused((await propose(pager(2, (pg, st) => (st === 2 ? { ...pg, values: [], isLast: false } : pg)))).p); });
  it('a project repeated across pages is refused', async () => { refused((await propose(pager(2, (pg, st) => (st === 2 ? { ...pg, values: [{ key: 'BBB' }, { key: 'CCC' }] } : pg)))).p); });
  it('a page larger than the page size that was requested is refused', async () => { refused((await propose(pager(2, (pg, st) => (st === 0 ? { ...pg, values: Array.from({ length: 51 }, (_, i) => ({ key: `X${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}` })), isLast: false, total: 99 } : pg)))).p); });
  it('a final page that leaves the total unmet is refused (incomplete coverage)', async () => { refused((await propose(pager(2, (pg, st) => (st === 4 ? { ...pg, total: 9 } : pg)))).p); });
  it('a last page that claims isLast while the total says more remain is refused', async () => { refused((await propose(pager(2, (pg, st) => (st === 0 ? { ...pg, isLast: true } : pg)))).p); });
  it('a page that reports the last page but lies low on total is refused', async () => { refused((await propose(pager(2, (pg) => ({ ...pg, total: 2 })))).p); });
  it('isLast that is not a boolean is refused', async () => { refused((await propose(pager(2, (pg) => ({ ...pg, isLast: 'true' })))).p); });
  it('a malformed project entry is refused', async () => { refused((await propose(pager(2, (pg, st) => (st === 0 ? { ...pg, values: [{ key: 'aaa' }, { key: 'BBB' }] } : pg)))).p); });
  it('a non-advancing endless server is refused rather than looping', async () => { const r = await propose(pager(2, (pg) => ({ ...pg, isLast: false, values: [{ key: 'AAA' }] }))); refused(r.p); });
});
