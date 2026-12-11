// @vitest-environment jsdom
/**
 * R77 XP07 / F03 / F06 / G17 install-to-first-result path for the effective-access coverage panel mounted in the gadget shell (governance/index.ts). The REAL gadget mount (mountGovernanceAdmin) is driven with an
 * invoke bound to the REAL enterprise registry over the simulated platform (synthetic actors): fresh install -> NOT_AVAILABLE (not "no access") -> a full collection -> PARTIAL (layers no engine reads are named) ->
 * a second complete collection -> the pair is COMPARABLE -> a collection in which grants could not be read -> the pair is NOT_COMPARABLE and never "no change" -> export is hash-bound and names no person.
 * Label: LOCALLY_REACHABLE (simulated platform context; no hosted proof). No Jira write is possible through these keys (read-only registry classification).
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { mountGovernanceAdmin } from '../../../src/gadget-ui/src/governance/index';
import { mountAccessCoveragePanel } from '../../../src/gadget-ui/src/governance/accessCoveragePanel';
import { canonicalJson, sha256Hex } from '../../../src/domain/enterprise/canonical';

const admin = { accountId: 'SYN_admin' };
const NO_PEOPLE = /SYN_|accountId|"email|@[a-z]+\.[a-z]|ap1_|"members"|"memberList"/i;
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise((x) => setTimeout(x, 0)); };
const q = <T extends Element = HTMLElement>(r: ParentNode, s: string): T => { const e = r.querySelector<T>(s); if (!e) throw new Error(`missing ${s}`); return e; };
async function full(a: any, req: string, want = 'COMMITTED') { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, admin); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe(want); }

describe('effective-access coverage panel: install to first result', () => {
  it('fresh install -> NOT_AVAILABLE -> collect -> PARTIAL with NOT_READ layers -> second collection COMPARABLE -> degraded collection NOT_COMPARABLE -> export hash-bound, no person data', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'wsaccov', users: 30, projects: 6, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never } as never);
    const open = () => {
      document.body.innerHTML = ''; const host = document.createElement('div'); document.body.appendChild(host);
      const calls: string[] = []; const saved: any[] = [];
      mountGovernanceAdmin(host, async (k, p) => { calls.push(k); return a.call(k, p, admin); });
      const panelHost = q(host, '#ft-access-coverage-mount');   // the shell mounts the panel in its own host
      expect(panelHost.getAttribute('data-ft-access-coverage-panel')).toBe('1'); expect(calls).not.toContain('ft_getAccessCoverage_v1');   // this panel requests nothing on mount (other shell panels load their own lists)
      calls.length = 0; panelHost.replaceChildren(); mountAccessCoveragePanel(panelHost, async (k, p) => { calls.push(k); return a.call(k, p, admin); }, { download: (n, t, ty) => saved.push([n, t, ty]) });
      return { panelHost, calls, saved };
    };
    const show = async (s: { panelHost: HTMLElement }) => { q<HTMLButtonElement>(s.panelHost, '[data-ft-cov-run]').click(); await flush(); return q(s.panelHost, '[data-ft-cov-result]').getAttribute('data-ft-state'); };

    // 1. fresh install: no collection. Not available, and said not to mean no access.
    let s = open(); expect(await show(s)).toBe('NOT_AVAILABLE'); expect(s.calls.filter((k) => k.startsWith('ft_getAccess') || k === 'ft_exportAccessIntelligence_v1')).toEqual(['ft_getAccessCoverage_v1']);
    expect(s.panelHost.textContent).toMatch(/Nothing is shown rather than an empty result that could be mistaken for no access/); expect(s.panelHost.textContent).toMatch(/Permission scheme grants per project: not collected/);
    expect(s.panelHost.querySelector('[data-ft-cov-export]')).toBeNull();

    // 2. one full collection: the usual answer is PARTIAL (the layers no engine reads are named), history is a single observation
    await a.rt.world.advance(25 * 3_600_000); await full(a, 'wscov-collect-0001');
    s = open(); expect(await show(s)).toBe('PARTIAL');
    const t1 = s.panelHost.textContent ?? '';
    expect(t1).toMatch(/Permission scheme grants per project: evaluated/); expect(t1).toMatch(/Nested groups: not read/); expect(t1).toMatch(/Issue-level security: not collected/); expect(t1).toMatch(/Who is in a group: not collected/);
    expect(t1).toMatch(/Effective access of one person: not collected/); expect(t1).toMatch(/Shared filters and dashboards: not collected/); expect(t1).toMatch(/Number of people in each group \(counts only\): not collected/);
    expect(t1).toMatch(/Effective access is therefore NOT fully known/); expect(t1).toMatch(/History: single observation/); expect(t1).not.toMatch(/\b(compliant|certified|guaranteed?)\b|all clear/i);
    expect(q(s.panelHost, '[data-ft-cov-status]').textContent).toMatch(/not fully known/);

    // 3. second complete collection: the pair is comparable
    await a.rt.world.advance(13 * 3_600_000); await full(a, 'wscov-collect-0002');
    s = open(); expect(await show(s)).toBe('PARTIAL'); expect(s.panelHost.textContent).toMatch(/History: observed series/); expect(s.panelHost.textContent).toMatch(/Comparable: /);
    const d2 = (await a.call('ft_getAccessCoverage_v1', {}, admin)).data; expect(d2.history.pairs).toHaveLength(1); expect(d2.history.pairs[0].comparability).toBe('COMPARABLE'); expect(d2.fullCoverage).toBe(false);

    // 4. a committed collection in which two projects' role reads came back malformed: grants PARTIAL (those projects are NOT evaluated), and the pair with it reads NOT_COMPARABLE
    a.rt.world.faults.jiraFault('roles-malformed', { path: /^project\/\{key\}\/role\/\{id\}$/, nth: 1, times: 2 }, { kind: 'malformed' });
    await a.rt.world.advance(13 * 3_600_000); await full(a, 'wscov-collect-0003');
    const d3 = (await a.call('ft_getAccessCoverage_v1', {}, admin)).data;
    const grants = d3.layers.find((l: any) => l.id === 'PERMISSION_SCHEME_GRANTS');
    expect(a.rt.world.faults.unfired(), 'the injected fault must actually fire').toEqual([]); expect(grants.state).toBe('PARTIAL');
    {
      expect(d3.latest.projectsNotEvaluated).toBeGreaterThan(0); expect(d3.history.state).toBe('PARTIAL_HISTORY');
      expect(d3.history.pairs.some((p: any) => p.comparability === 'NOT_COMPARABLE' && p.reasons.includes('TO_RUN_GRANTS_PARTIAL'))).toBe(true);
      s = open(); expect(await show(s)).toBe('PARTIAL'); expect(s.panelHost.textContent).toMatch(/Not comparable: /); expect(s.panelHost.textContent).toMatch(/not a statement that nothing changed/); expect(s.panelHost.textContent).toMatch(/were NOT evaluated/);
    }
    expect(d3.fullCoverage).toBe(false);

    // 5. export: hash-bound document of the same view, the panel downloads it, no person data anywhere
    s = open(); await show(s); q<HTMLButtonElement>(s.panelHost, '[data-ft-cov-export]').click(); await flush();
    expect(s.saved).toHaveLength(1); const doc = JSON.parse(s.saved[0][1]); const { contentHash, ...body } = doc;
    expect(contentHash).toBe(sha256Hex(canonicalJson(body))); expect(doc.schema).toBe('ft.access-intelligence-export@1'); expect(doc.view).toBe('COVERAGE'); expect(s.saved[0][0]).toMatch(/^firsttry-access-coverage-[0-9a-f]{12}\.json$/);
    for (const d of [d2, d3, doc]) expect(JSON.stringify(d)).not.toMatch(NO_PEOPLE);
    expect(q(s.panelHost, '[data-ft-cov-status]').textContent).toMatch(/not a certification or a backup/);
    expect(a.errors).toEqual([]);
  }, 400000);

  it('server contract: strict request, non-administrator refused, nothing to export without a collection, another installation sees nothing', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'wsaccov2', users: 20, projects: 3, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never } as never);
    expect(await a.call('ft_getAccessCoverage_v1', { x: 1 }, admin)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await a.call('ft_exportAccessIntelligence_v1', { view: 'COVERAGE' }, admin)).toMatchObject({ ok: false, code: 'NOTHING_TO_EXPORT' });
    expect(await a.call('ft_exportAccessIntelligence_v1', { view: 'COVERAGE', z: 1 }, admin)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    await full(a, 'wscov2-collect-0001'); const b = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'wsaccov3', users: 20, projects: 3, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never } as never);
    expect((await b.call('ft_getAccessCoverage_v1', {}, admin)).data.status).toBe('NOT_AVAILABLE'); expect((await a.call('ft_getAccessCoverage_v1', {}, admin)).data.status).toBe('OK');
    a.transport.script = 'NOT_ADMIN'; expect(await a.call('ft_getAccessCoverage_v1', {}, admin)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  }, 300000);
});
