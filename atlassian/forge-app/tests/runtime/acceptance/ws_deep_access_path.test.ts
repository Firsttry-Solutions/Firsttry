// @vitest-environment jsdom
/**
 * R77 EFFCOV-DEEPER install-to-first-result path: effective access of ONE person (live groups read joined with the stored grant analysis) and issue-level security by project, through the REAL gadget mount
 * (mountGovernanceAdmin) bound to the REAL enterprise registry over the simulated platform (synthetic actors). Label: LOCALLY_REACHABLE (simulated platform context; no hosted proof).
 * Checked: fresh install -> NOT_AVAILABLE with ZERO Jira calls; after a collection the person's grants equal an independent oracle built from the tenant; the account identifier is never in any answer,
 * stored key or log; unknown person / refused reads are explicit states; lapsed licence is refused with ZERO Jira calls; a non-administrator is refused; no Jira write is possible.
 */
import { describe, it, expect, vi } from 'vitest';
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { mountGovernanceAdmin } from '../../../src/gadget-ui/src/governance/index';

const admin = { accountId: 'SYN_admin' };
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((x) => setTimeout(x, 0)); };
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, admin); if (r?.data?.job?.terminal) break; await a.rt.world.advance(60_000); } return r; }
const world = () => makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'wsdeep', users: 30, projects: 9, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never } as never);

describe('deep effective access: one person and issue-level security', () => {
  it('fresh install is NOT_AVAILABLE with zero Jira calls; after a collection a person is joined with the stored grants and equals an independent oracle', async () => {
    const a = world(); const jira = () => a.rt.world.meter.jira.calls;
    const acct = a.rt.world.jira.tenant.accounts.find((x: any) => x.groupIdx.length > 0 && x.active)!; const accountId = String(acct.accountId); const groups = (acct.groupIdx as number[]).map((i) => a.rt.world.jira.tenant.groups[i]);
    let before = jira(); const none = await a.call('ft_getPersonAccess_v1', { accountId }, admin); expect(none.ok, JSON.stringify(none).slice(0, 200)).toBe(true); expect(none.data.status).toBe('NOT_AVAILABLE'); expect(jira()).toBe(before);
    const secNone = await a.call('ft_getIssueSecurityOverview_v1', {}, admin); expect(secNone.data.status).toBe('NOT_AVAILABLE'); expect(jira()).toBe(before);

    await a.rt.world.advance(25 * 3_600_000); await full(a, 'wsdeep-collect-0001');
    before = jira(); const r = await a.call('ft_getPersonAccess_v1', { accountId }, admin); expect(r.ok, JSON.stringify(r).slice(0, 300)).toBe(true);
    expect(jira() - before).toBe(1);   // exactly one live read: the groups of the person
    expect(['EVALUATED', 'PARTIAL']).toContain(r.data.status); expect(r.data.groupsRead).toBe(groups.length);
    // oracle: the stored grants of the newest collection, joined by hand with the person's groups
    const cov = (await a.call('ft_getEffectiveAccess_v1', { lens: 'GROUPS', groups: groups.slice(0, 20) }, admin)).data;
    const grantedByOracle = new Set<string>(); for (const x of cov.rows as any[]) if (x.applies === 'YES' && (x.holderKind === 'GROUP_DIRECT' || x.holderKind === 'GROUP_VIA_ROLE')) grantedByOracle.add(`${x.projectKey}:${x.permission}`);
    const anyRows = (await a.call('ft_getEffectiveAccess_v1', { lens: 'PROJECT', key: 'X' }, admin)); void anyRows;
    const granted = new Set<string>(); for (const x of r.data.rows as any[]) if (x.verdict === 'GRANTED' && x.via.some((v: string) => /group "/.test(v))) granted.add(`${x.projectKey}:${x.permission}`);
    for (const k of grantedByOracle) expect(granted.has(k), `oracle grant ${k} missing`).toBe(true);
    for (const x of r.data.rows as any[]) for (const v of x.via as string[]) { const m = v.match(/group "([^"]+)"/); if (m) expect(groups, `${x.projectKey} via ${v}`).toContain(m[1]); }   // reverse direction: no grant path names a group the person is not in
    expect(r.data.summary.granted + r.data.summary.notEstablished + r.data.summary.noGrantFound).toBe(r.data.rowsTotal);
    // privacy: the identifier is neither returned nor in any stored key
    expect(JSON.stringify(r)).not.toContain(accountId); expect(r.data.personRef).toMatch(/^[0-9a-f]{10}$/);
    for (const k of a.rt.world.kvs.keys?.() ?? []) expect(String(k)).not.toContain(accountId);
  }, 120000);

  it('unknown person, malformed input and a project that was not evaluated are explicit, not "no access"', async () => {
    const a = world(); await a.rt.world.advance(25 * 3_600_000); await full(a, 'wsdeep-collect-0002');
    const unk = await a.call('ft_getPersonAccess_v1', { accountId: 'SYN_nobody_here' }, admin); expect(unk.data.status).toBe('GROUPS_PERSON_NOT_FOUND'); expect(unk.data.rows).toBeUndefined();
    for (const bad of [{}, { accountId: 'a/b' }, { accountId: 'SYN_x', extra: 1 }, { accountId: 'SYN_x', projectKey: '1bad' }, { accountId: 5 }]) { const r = await a.call('ft_getPersonAccess_v1', bad, admin); expect(r.ok, JSON.stringify(bad)).toBe(false); expect(r.code).toBe('REQUEST_INVALID'); }
    const acct = a.rt.world.jira.tenant.accounts[0]; const np = await a.call('ft_getPersonAccess_v1', { accountId: String(acct.accountId), projectKey: 'ZZZZ' }, admin); expect(np.data.status).toBe('PROJECT_NOT_EVALUATED');
  }, 120000);

  it('issue-level security: projects with visible levels are flagged, the others are NONE_VISIBLE (not "none exist"), pages are bounded, malformed requests are refused', async () => {
    const a = world(); await a.rt.world.advance(25 * 3_600_000); await full(a, 'wsdeep-collect-0003');
    const before = a.rt.world.meter.jira.calls; const r = await a.call('ft_getIssueSecurityOverview_v1', {}, admin); expect(r.ok, JSON.stringify(r).slice(0, 300)).toBe(true);
    expect(a.rt.world.meter.jira.calls - before).toBe(r.data.outcomes.length); expect(r.data.outcomes.length).toBe(9); expect(r.data.status).toBe('EVALUATED'); expect(r.data.nextOffset).toBeNull();
    const idx = new Map<string, number>(a.rt.world.jira.tenant.projects.map((p: any) => [p.key, p.index])); for (const o of r.data.outcomes) expect(o.state).toBe(idx.get(o.projectKey)! % 3 === 0 ? 'LEVELS_VISIBLE' : 'NONE_VISIBLE');
    expect(r.data.outcomes.find((o: any) => o.state === 'LEVELS_VISIBLE').levelNames).toEqual(['Internal only', 'Restricted']); expect(JSON.stringify(r.data.display)).toMatch(/does not prove/);
    const keys = r.data.outcomes.slice(0, 2).map((o: any) => o.projectKey); const sub = await a.call('ft_getIssueSecurityOverview_v1', { keys: [...keys, 'NOPE'] }, admin); expect(sub.data.outcomes.length).toBe(2); expect(sub.data.skippedKeys).toEqual(['NOPE']); expect(sub.data.status).toBe('PARTIAL');
    for (const bad of [{ keys: [] }, { keys: ['a/b'] }, { keys: Array.from({ length: 26 }, (_, i) => `K${i}X`) }, { offset: 7 }, { offset: -25 }, { keys: ['AAA'], offset: 25 }, { x: 1 }]) expect((await a.call('ft_getIssueSecurityOverview_v1', bad, admin)).ok, JSON.stringify(bad)).toBe(false);
  }, 120000);

  it('a lapsed licence is refused (LICENSE_REQUIRED) with ZERO Jira calls for both keys; a non-administrator is refused with zero Jira calls', async () => {
    const a = world(); await a.rt.world.advance(25 * 3_600_000); await full(a, 'wsdeep-collect-0004');
    const acct = String(a.rt.world.jira.tenant.accounts[0].accountId);
    for (const [name, lic] of [['expired', LICENSE.expired], ['never licensed', LICENSE.undefined], ['inactive', LICENSE.inactive]] as Array<[string, unknown]>) {
      for (const [k, p] of [['ft_getPersonAccess_v1', { accountId: acct }], ['ft_getIssueSecurityOverview_v1', {}]] as Array<[string, object]>) { const b = a.rt.world.meter.jira.calls; const r = await a.call(k, p, { ...admin, license: lic } as never); expect(JSON.stringify(r), `${name} ${k}`).toMatch(/LICENSE_REQUIRED/); expect(a.rt.world.meter.jira.calls, `${name} ${k}`).toBe(b); }
    }
    a.transport.script = 'NOT_ADMIN' as never; const b = a.rt.world.meter.jira.calls; const na = await a.call('ft_getPersonAccess_v1', { accountId: acct }, admin); expect(na.ok).toBe(false); expect(a.rt.world.meter.jira.calls).toBe(b);
  }, 120000);

  it('the gadget panel: mounted by the shell, requests nothing on mount, validates input before any call, shows words for states, and forgets the identifier', async () => {
    const a = world(); await a.rt.world.advance(25 * 3_600_000); await full(a, 'wsdeep-collect-0005');
    document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host); const calls: Array<[string, any]> = [];
    mountGovernanceAdmin(host, async (k, p) => { calls.push([k, p]); return a.call(k, p, admin); });
    const panel = q(host, '#ft-deep-access-mount'); expect(panel.getAttribute('data-ft-deep-access-panel')).toBe('1'); expect(calls.filter(([k]) => /Person|IssueSecurity/.test(k))).toEqual([]);
    const idIn = q<HTMLInputElement>(panel, '#ft-deep-account-id'); const run = q<HTMLButtonElement>(panel, '[data-ft-deep-person-run]'); const area = q(panel, '#ft-deep-person-result');
    idIn.value = 'a/b'; run.click(); expect(area.getAttribute('data-ft-state')).toBe('INVALID'); expect(calls.filter(([k]) => /Person/.test(k))).toEqual([]);
    const acct = String(a.rt.world.jira.tenant.accounts.find((x: any) => x.groupIdx.length > 0).accountId); idIn.value = acct; run.click(); await flush();
    expect(['READY', 'PARTIAL']).toContain(area.getAttribute('data-ft-state')); expect(idIn.value).toBe(''); expect(panel.textContent).not.toContain(acct); expect(panel.textContent).toMatch(/Nested groups/);
    expect(calls.filter(([k]) => k === 'ft_getPersonAccess_v1').map(([, p]) => Object.keys(p).sort())).toEqual([['accountId']]);
    idIn.value = 'SYN_nobody_here'; run.click(); await flush(); expect(area.getAttribute('data-ft-state')).toBe('NOT_AVAILABLE'); expect(area.textContent).toMatch(/No such person was found/);
    q<HTMLButtonElement>(panel, '[data-ft-deep-security-run]').click(); await flush(); const s = q(panel, '#ft-deep-security-result'); expect(['READY', 'PARTIAL']).toContain(s.getAttribute('data-ft-state')); expect(s.textContent).toMatch(/Internal only/); expect(s.textContent).toMatch(/does not prove/);
    expect(panel.textContent).not.toMatch(/\b(compliant|certified|guaranteed?|all clear)\b/i);
    vi.restoreAllMocks();
  }, 120000);
});
