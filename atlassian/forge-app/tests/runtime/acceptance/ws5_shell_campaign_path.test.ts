// @vitest-environment jsdom
/**
 * R77 WS5 install-to-first-result path for the campaign detail panel mounted in the gadget shell (governance/index.ts). The REAL gadget mount (mountGovernanceAdmin) is driven with an invoke bound to the REAL
 * enterprise registry over the simulated platform (synthetic actors, identity persistence approved in the harness): fresh installation -> the panel lists NO campaign (not an all-clear) -> stored evidence,
 * a template and a campaign exist -> the panel shows its summary, progress and completion criteria and the record check is CONSISTENT -> a revision with no newer evidence is refused in words and writes nothing
 * -> newer evidence arrives -> the panel revises (confirmed) and the list shows revision 2 with revision 1 cancelled -> a recurring series answers "not due yet" without writing -> with an expired
 * subscription the stored campaign still reads and the revision is refused as LICENCE -> a non-administrator sees a refusal and no data. Label: LOCALLY_REACHABLE (simulated platform context; no hosted proof).
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { seedSnapshot } from '../../support/runtime/governanceWorld.mts';
import { legacySnapshot, TEMPLATE, createReq } from '../../domain/enterprise/runtimeC/harness.mts';
import { mountGovernanceAdmin } from '../../../src/gadget-ui/src/governance/index';

const DAY = 86_400_000;
const admin = { accountId: 'SYN_admin' };
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((x) => setTimeout(x, 0)); };
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
const btn = (h: ParentNode, text: string) => [...h.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;
const MONTHLY = { ...TEMPLATE, templateId: 'monthly-access-review', recurrence: { frequency: 'MONTHLY', intervalDays: null, anchorUtc: '2026-12-01T00:00:00.000Z' } };

describe('WS5 shell: campaign detail, install to first result', () => {
  it('fresh install -> EMPTY -> campaign created -> summary/progress/completion -> record check CONSISTENT -> revise refused (no newer evidence) -> newer evidence -> revised -> series not due -> lapse and non-admin refusals', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'ws5camp', users: 20, projects: 3, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never } as never); H.world = a.rt.world;
    const who: { v: { accountId: string; license?: unknown } } = { v: admin }; const all_: string[] = []; const calls = (): string[] => all_.filter((k) => k.startsWith('ft_camp'));
    const open = (as: { accountId: string; license?: unknown } = admin) => {
      who.v = as; document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host);  all_.length = 0;
      mountGovernanceAdmin(host, async (k, p) => { all_.push(k); return a.call(k, p, as.license === undefined ? as : { accountId: as.accountId, license: as.license }); });
      return q(host, '#ft-campaign-detail-mount');
    };
    const list = async (as?: any) => { const p = open(as); q<HTMLButtonElement>(p, '[data-ft-cd-run]').click(); await flush(); return p; };
    const lstate = (p: ParentNode) => q(p, '[data-ft-cd-list]').getAttribute('data-ft-state');
    const wstate = (p: ParentNode) => q(p, '[data-ft-write-state]').getAttribute('data-ft-write-state');
    const readCampaigns = async () => (await a.call('ft_campList_v1', { limit: 50 }, admin)).data.items as any[];

    // 1. fresh install: no campaign, said plainly (not an all-clear); nothing was requested before the button
    let p = open(); expect(calls()).toEqual([]); q<HTMLButtonElement>(p, '[data-ft-cd-run]').click(); await flush();
    expect(lstate(p)).toBe('EMPTY'); expect(p.textContent).toMatch(/says nothing about whether a review took place/); expect(calls()).toEqual(['ft_campList_v1']);

    // 2. stored evidence, a template and a campaign exist (created through the existing campaign keys)
    const baseMs = a.rt.ports.clock.nowMs() - DAY; seedSnapshot(a, legacySnapshot(), baseMs);
    expect((await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, admin)).ok).toBe(true);
    const created = await a.call('ft_campCreateCampaign_v1', createReq(), admin); expect(created.ok).toBe(true); const id1 = created.data.result.campaignId as string;

    // 3. the panel lists it and opens it: summary, progress, completion criteria in words
    p = await list(); expect(lstate(p)).toBe('READY'); expect(p.textContent).toMatch(/q4-2026 · revision 1 · DRAFT/);
    btn(p, 'Show details').click(); await flush();
    expect(calls()).toEqual(expect.arrayContaining(['ft_campGet_v1', 'ft_campProgress_v1', 'ft_campCompletion_v1']));
    expect(q(p, '[data-ft-cd-summary]').getAttribute('data-ft-state')).toBe('READY'); expect(q(p, '[data-ft-cd-summary]').textContent).toMatch(/State:DRAFT/); expect(q(p, '[data-ft-cd-summary]').textContent).toMatch(/Evidence:collected 2026-12-04/);
    expect(q(p, '[data-ft-cd-progress]').getAttribute('data-ft-state')).toBe('READY'); expect(q(p, '[data-ft-completion]').getAttribute('data-ft-completion')).toBe('NOT_MET');
    expect(q(p, '[data-ft-cd-evidence-hash]').textContent).toMatch(/^[0-9a-f]{64}$/);

    // 4. record check: consistent (a check of stored data, not a certification)
    btn(p, 'Check stored records').click(); await flush(); expect(q(p, '[data-ft-verify-state]').getAttribute('data-ft-verify-state')).toBe('CONSISTENT'); expect(calls()).toContain('ft_campVerifyIntegrity_v1');
    // a wrong expected hash is reported by the server as a problem, in words
    q<HTMLInputElement>(p, '#ft-cd-expected').value = '0'.repeat(64); btn(p, 'Check stored records').click(); await flush();
    expect(q(p, '[data-ft-verify-state]').getAttribute('data-ft-verify-state')).toBe('PROBLEMS'); expect(q(p, '[data-ft-cd-problems]').textContent).toMatch(/not the evidence hash you entered/);

    // 5. revise with no newer evidence: the server refuses in words and nothing is written
    btn(p, 'Revise on newer evidence').click(); await flush(); expect(calls().filter((k) => k === 'ft_campRevise_v1').length).toBe(0); q<HTMLButtonElement>(p, '[data-ft-confirm-yes]').click(); await flush();
    expect(wstate(p)).toBe('REFUSED'); expect(q(p, '[data-ft-write-state]').textContent).toMatch(/Not recorded: .*nothing to revise/); expect(await readCampaigns()).toHaveLength(1);

    // 6. newer evidence arrives; the panel revises (confirmed) and shows revision 2; revision 1 is cancelled and kept
    await a.rt.world.advance(2 * 3_600_000); seedSnapshot(a, legacySnapshot({ collectedAtUtc: '2026-12-04T14:00:00.000Z', extraProject: true }), baseMs + 3_600_000);
    btn(p, 'Revise on newer evidence').click(); await flush(); q<HTMLButtonElement>(p, '[data-ft-confirm-yes]').click(); await flush();
    expect(wstate(p)).toBe('APPLIED'); expect(q(p, '[data-ft-write-state]').textContent).toMatch(/Revision 2 was created .*earlier revision is cancelled and its records are kept/); expect(q(p, '#ft-cd-detail-title').textContent).toBe('Campaign q4-2026, revision 2');
    const all = await readCampaigns(); expect(all.map((c) => [c.revision, c.status]).sort()).toEqual([[1, 'CANCELLED'], [2, 'DRAFT']]); expect(all.find((c) => c.revision === 1).campaignId).toBe(id1);
    expect(q(p, '[data-ft-cd-summary]').textContent).toMatch(/Revises:an earlier revision/); btn(p, 'Check stored records').click(); await flush(); expect(q(p, '[data-ft-verify-state]').getAttribute('data-ft-verify-state')).toBe('CONSISTENT');
    expect(lstate(p)).toBe('READY'); expect(p.querySelectorAll('[data-ft-cd-campaigns] li').length).toBe(2);

    // 7. a recurring series: preparing the next instance before it is due writes nothing and says so
    expect((await a.call('ft_campCreateTemplate_v1', { template: MONTHLY }, admin)).ok).toBe(true);
    const s0 = await a.call('ft_campCreateCampaign_v1', { template: { templateId: MONTHLY.templateId, version: 1 }, scope: createReq().scope, series: { seriesId: 'monthly', index: 0 }, requestId: 'series-create-0001' }, admin); expect(JSON.stringify(s0)).toMatch(/"ok":true/);
    const before = (await readCampaigns()).length; p = await list(); const seriesLi = [...p.querySelectorAll<HTMLElement>('[data-ft-cd-campaigns] li')].find((li) => /monthly/.test(li.textContent ?? ''))!; q<HTMLButtonElement>(seriesLi, 'button').click(); await flush();
    expect(q(p, '[data-ft-cd-summary]').textContent).toMatch(/recurring series monthly, instance 0/); btn(p, 'Prepare the next instance').click(); await flush(); q<HTMLButtonElement>(p, '[data-ft-confirm-yes]').click(); await flush();
    expect(wstate(p)).toBe('NO_CHANGE'); expect(q(p, '[data-ft-write-state]').textContent).toMatch(/^Nothing was written: /); expect(await readCampaigns()).toHaveLength(before);

    // 8. expired subscription: the stored campaign still reads, the write is refused as LICENCE and writes nothing
    p = await list({ accountId: 'SYN_admin', license: LICENSE.expired }); expect(lstate(p)).toBe('READY');
    q<HTMLButtonElement>(p, '[data-ft-cd-campaigns] button').click(); await flush(); expect(q(p, '[data-ft-cd-summary]').getAttribute('data-ft-state')).toBe('READY');
    btn(p, 'Revise on newer evidence').click(); await flush(); q<HTMLButtonElement>(p, '[data-ft-confirm-yes]').click(); await flush();
    expect(wstate(p)).toBe('LICENCE'); expect(q(p, '[data-ft-write-state]').textContent).toMatch(/^Not recorded: /); expect(await readCampaigns()).toHaveLength(before);

    // 9. not an administrator: the refusal is shown and no campaign data
    a.transport.script = 'NOT_ADMIN'; p = await list({ accountId: 'SYN_reader' }); expect(lstate(p)).toBe('UNAUTHORISED'); expect(p.querySelector('[data-ft-cd-campaigns]')).toBeNull();
    expect(a.errors).toEqual([]);
  }, 300000);
});
