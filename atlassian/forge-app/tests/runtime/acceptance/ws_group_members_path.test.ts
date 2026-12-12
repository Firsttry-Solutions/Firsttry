// @vitest-environment jsdom
/**
 * R77 EFFCOV-DEEPER install-to-first-result path: members of ONE group (live, paged) beside the stored grant paths that name the group, through the REAL gadget mount bound to the REAL enterprise registry over the
 * simulated platform (synthetic actors). Label: LOCALLY_REACHABLE (simulated platform context; no hosted proof). Checked: fresh install NOT_AVAILABLE with zero Jira calls; members equal an independent oracle
 * across pages; grant paths equal the stored analysis; refused / unknown group are explicit states; malformed input refused; lapsed licence refused with zero Jira calls; non-admin refused; panel validates input.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { mountGovernanceAdmin } from '../../../src/gadget-ui/src/governance/index';

const admin = { accountId: 'SYN_admin' };
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((x) => setTimeout(x, 0)); };
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, admin); if (r?.data?.job?.terminal) break; await a.rt.world.advance(60_000); } return r; }
const world = () => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'wsgrp', users: 300, projects: 9, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never } as never);
const biggest = (a: any) => { const t = a.rt.world.jira.tenant; const counts = t.groups.map((_: string, i: number) => t.accounts.filter((x: any) => x.groupIdx.includes(i)).length); const i = counts.indexOf(Math.max(...counts)); return { name: String(t.groups[i]), count: counts[i] as number, idx: i }; };

describe('group members and the grants that name the group', () => {
  it('fresh install is NOT_AVAILABLE with zero Jira calls; afterwards members across pages equal an independent oracle and grants equal the stored analysis', async () => {
    const a = world(); const jira = () => a.rt.world.meter.jira.calls; const g = biggest(a); expect(g.count).toBeGreaterThan(50);
    let before = jira(); const none = await a.call('ft_getGroupMembers_v1', { groupName: g.name }, admin); expect(none.ok).toBe(true); expect(none.data.status).toBe('NOT_AVAILABLE'); expect(jira()).toBe(before);
    await a.rt.world.advance(25 * 3_600_000); await full(a, 'wsgrp-collect-0001');
    before = jira(); const r = await a.call('ft_getGroupMembers_v1', { groupName: g.name }, admin); expect(r.ok, JSON.stringify(r).slice(0, 300)).toBe(true);
    expect(jira() - before).toBe(Math.ceil(g.count / 50)); expect(r.data.status).toBe('EVALUATED'); expect(r.data.membersRead).toBe(g.count); expect(r.data.membersTotal).toBe(g.count);
    const oracle = new Set<string>(a.rt.world.jira.tenant.accounts.filter((x: any) => x.groupIdx.includes(g.idx)).map((x: any) => String(x.accountId)));
    expect(r.data.members.length).toBe(Math.min(200, g.count)); expect(r.data.membersTruncated).toBe(g.count > 200);
    for (const id of oracle) expect(JSON.stringify(r)).not.toContain(id);   // only hashed references leave the service
    // grants: every stored row naming the group appears, and every returned row names the group
    const cov = (await a.call('ft_getEffectiveAccess_v1', { lens: 'GROUPS', groups: [g.name] }, admin)).data;
    const want = (cov.rows as any[]).filter((x) => x.applies === 'YES' && (x.holderKind === 'GROUP_DIRECT' || x.holderKind === 'GROUP_VIA_ROLE')).length;
    expect(r.data.grants.total).toBe(want); for (const x of r.data.grants.rows) expect(x.path).toContain(`"${g.name}"`);
    expect(JSON.stringify(r.data.display)).toMatch(/not "no access"|Not a certification/);
  }, 180000);

  it('unknown group and malformed input are explicit; a lapsed licence and a non-administrator are refused with zero Jira calls', async () => {
    const a = world(); await a.rt.world.advance(25 * 3_600_000); await full(a, 'wsgrp-collect-0002');
    const unk = await a.call('ft_getGroupMembers_v1', { groupName: 'no-such-group-here' }, admin); expect(unk.data.status).toBe('MEMBERS_GROUP_NOT_FOUND'); expect(unk.data.members).toBeUndefined();
    for (const bad of [{}, { groupName: '' }, { groupName: 'a<b' }, { groupName: 'x'.repeat(256) }, { groupName: 5 }, { groupName: 'g', extra: 1 }]) { const r = await a.call('ft_getGroupMembers_v1', bad, admin); expect(r.ok, JSON.stringify(bad).slice(0, 60)).toBe(false); expect(r.code).toBe('REQUEST_INVALID'); }
    const g = biggest(a);
    for (const [name, lic] of [['expired', LICENSE.expired], ['never licensed', LICENSE.undefined], ['inactive', LICENSE.inactive]] as Array<[string, unknown]>) { const b = a.rt.world.meter.jira.calls; const r = await a.call('ft_getGroupMembers_v1', { groupName: g.name }, { ...admin, license: lic } as never); expect(JSON.stringify(r), name).toMatch(/LICENSE_REQUIRED/); expect(a.rt.world.meter.jira.calls, name).toBe(b); }
    a.transport.script = 'NOT_ADMIN' as never; const b = a.rt.world.meter.jira.calls; const na = await a.call('ft_getGroupMembers_v1', { groupName: g.name }, admin); expect(na.ok).toBe(false); expect(a.rt.world.meter.jira.calls).toBe(b);
  }, 180000);

  it('the gadget panel: requests nothing on mount, validates before any call, shows the group result', async () => {
    const a = world(); await a.rt.world.advance(25 * 3_600_000); await full(a, 'wsgrp-collect-0003'); const g = biggest(a);
    document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); const calls: Array<[string, any]> = [];
    mountGovernanceAdmin(host, async (k, p) => { calls.push([k, p]); return a.call(k, p, admin); });
    const panel = q(host, '#ft-deep-access-mount'); expect(calls.filter(([k]) => /GroupMembers/.test(k))).toEqual([]);
    const inp = q<HTMLInputElement>(panel, '#ft-deep-group-name'); const run = q<HTMLButtonElement>(panel, '[data-ft-deep-group-run]'); const area = q(panel, '#ft-deep-group-result');
    inp.value = 'a<b'; run.click(); expect(area.getAttribute('data-ft-state')).toBe('INVALID'); expect(calls.filter(([k]) => /GroupMembers/.test(k))).toEqual([]);
    inp.value = g.name; run.click(); await flush(); expect(calls.filter(([k]) => /GroupMembers/.test(k)).length).toBe(1); expect(area.getAttribute('data-ft-state')).toBe('READY'); expect(area.textContent).toContain('member(s) read');
  }, 180000);
});
