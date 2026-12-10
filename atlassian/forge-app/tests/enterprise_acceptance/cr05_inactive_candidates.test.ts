/** R77 CR-05: inactive-account candidates with honest limits (read-only; no savings figure, no deactivation, last-active UNKNOWN). Harness proof only. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { readFileSync } from 'node:fs';

const who = { accountId: 'SYN_admin' };
const fresh = () => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'cr05', users: 40, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
async function full(a: ReturnType<typeof fresh>) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'cr05-full-0001', collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } }
const MONEY = /[$€£]\s?\d|\b\d[\d,.]*\s?(USD|EUR|GBP)\b|\bsav(e|ing|ings)\b[^.]*\d|\d\s(per)\s(seat|user|month|year)\b/i;

describe('CR-05 inactive-account candidates', () => {
  it('states what "inactive" means, reconciles counts with the hygiene view and health queue, shows last-active UNKNOWN, and carries no savings figure', async () => {
    const a = fresh(); await full(a);
    const h = (await a.call('ft_getHygieneView_v1', {}, who)).data; expect(h.status).toBe('OK');
    expect(h.accounts.statement).toMatch(/Inactive means the account state reported by Jira[\s\S]*No last-activity[\s\S]*not a savings figure/); expect(h.accounts).toMatchObject({ label: 'OBSERVED_ACCOUNT_STATE', lastActivity: 'UNKNOWN' }); expect(h.accounts.active + h.accounts.inactive).toBe(h.accounts.total);
    expect(h.dataAvailability.find((x: any) => /Last activity/.test(x.datum)).state).toBe('UNKNOWN');
    const q = (await a.call('ft_getHealthQueue_v1', {}, who)).data; const item = (q.items ?? q.queue ?? []).find((x: any) => x.category === 'ACCOUNTS');
    if (item) { expect(item.basis).toBe('OBSERVED'); expect(JSON.stringify(item)).toContain(String(h.accounts.inactive)); }
    const m = JSON.stringify([h, q]).match(MONEY); expect(m && m[0]).toBeNull(); expect(JSON.stringify([h, q])).not.toMatch(/SYN_|accountId|@/);
  }, 120000);
  it('exposes no deactivation or savings capability: no write key for accounts exists in the inventory module and the UI never offers one', () => {
    const src = readFileSync('src/resolvers/enterprise/modules/inventory.ts', 'utf8');
    expect(src).not.toMatch(/deactivat|asApp\(\)\.requestJira\([^)]*\{[^}]*method:\s*'(POST|PUT|DELETE)'/i);
    const ui = readFileSync('src/gadget-ui/src/governance/inventoryPanel.ts', 'utf8'); expect(ui).not.toMatch(/deactivat|offboard/i);
  });
  it('is readable in every licence state (stored-evidence read) and refused for a non-administrator', async () => {
    const a = fresh(); await full(a);
    for (const n of ['active', 'trial', 'inactive', 'expired', 'undefined', 'malformed'] as const) expect((await a.call('ft_getHygieneView_v1', {}, { ...who, license: LICENSE[n] })).ok, n).toBe(true);
    a.transport.script = 'NOT_ADMIN'; expect(await a.call('ft_getHygieneView_v1', {}, who)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  }, 120000);
});

describe('CR-03 grant path per row (no new scope)', () => {
  it('group usage rows name the path (direct scheme grant or through a project role), deterministic order; unreadable projects make the surface INCOMPLETE, never all-clear', async () => {
    const { groupUsage } = await import('../../src/domain/enterprise/inventory/health');
    const pa = (gs: Array<[string, string]>) => ({ anyone: false, groups: gs.map(([name, via]) => ({ name, via })), roles: [] });
    const proj = (k: string, b: Array<[string, string]>, ad: Array<[string, string]> = []) => ({ key: k, name: k, style: 's', schemeId: '1', schemeName: 'S1', browse: pa(b), administer: pa(ad) }) as never;
    const u = groupUsage([proj('B', [['g', 'role:Developers']]), proj('A', [['g', 'direct'], ['g', 'role:Admins']], [['g', 'direct']])], 'g', 0).surfaces[0];
    expect(u.items.map((i) => `${i.projectKey}:${i.permission}:${i.via}`)).toEqual(['A:ADMINISTER:direct', 'A:BROWSE:direct', 'A:BROWSE:role:Admins', 'B:BROWSE:role:Developers']);
    const none = groupUsage([proj('A', [])], 'g', 3).surfaces[0]; expect(none).toMatchObject({ count: 0, state: 'INCOMPLETE', projectsNotEvaluated: 3 });
  });
  it('project review shows the path of every grant and says "not evaluated" for an unread project instead of an empty answer', async () => {
    const a = fresh(); await full(a);
    const dep = (await a.call('ft_getDependencyImpact_v1', {}, who)).data; expect(dep.status).toBe('OK');
    const keys = (await a.call('ft_getEffectiveAccessReview_v1', {}, who)).data; expect(keys.status).not.toBe('NOT_AVAILABLE');
    const miss = await a.call('ft_getProjectReview_v1', { key: 'NOPE' }, who); expect(miss.data.status).toBe('PROJECT_NOT_EVALUATED'); expect(miss.data).toHaveProperty('projectsNotEvaluated');
    const k = dep.view.schemes.length ? dep.view.schemes[0].sampleProjectKeys[0] : null; expect(k).toBeTruthy();
    const pr = (await a.call('ft_getProjectReview_v1', { key: k }, who)).data; expect(pr.status).toBe('OK');
    for (const part of [pr.browse, pr.administer]) for (const g of part.groups) expect(g.via).toMatch(/^(direct|role:.+)$/);
    expect(pr.project.schemeName).toBeTruthy();
  }, 120000);
});
