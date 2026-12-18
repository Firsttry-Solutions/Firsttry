// @vitest-environment jsdom
/** OPS-JOURNEY 3 recertification screen (R77): real mount, clicks in jsdom; the invoke is the REAL resolver module over the real storage module (deep run source injected: a committed deep run needs the sharded store). Presentation only. */
import { describe, it, expect } from 'vitest';
import { wireOpsRecert } from '../../../../src/gadget-ui/src/governance/opsRecert';
import { collectObservation } from '../../../../src/infra/enterprise/opintelRecert';
import { journeyWorld, type World } from '../../../support/r77/journeyWorld.mts';

const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };
const open = async (root: HTMLElement) => { (root as HTMLDetailsElement).open = true; root.dispatchEvent(new Event('toggle')); await flush(); };
const click = async (el: HTMLElement | null) => { expect(el).not.toBeNull(); el!.click(); await flush(); };
const q = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const perm = (o: object = {}) => ({ anyone: false, anyLoggedIn: false, applicationRoles: [], customerPortalOnly: false, groups: [], roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [], ...o });
const proj = (key: string, browse: object) => ({ key, name: key, style: 'classic', schemeId: '1', schemeName: 'S', browse: perm(browse), administer: perm() });
const run = (id: string, status = 'EVALUATED', failed = 0, projects = [proj('AAA', { groups: [{ name: 'g1', via: 'direct' }] }), proj('BBB', { anyLoggedIn: true })]) => async () => ({ status: 'OK' as const, run: { runId: id, contentHash: 'h'.repeat(64), grants: { status, projects, projectsFailed: failed } as never } });
const observe = (w: World, id: string, src = run(id)) => collectObservation(w.kv, new Date(w.clock.t).toISOString(), src);
const rowOf = (key: string) => document.querySelector(`[data-ft-rc-row="${key}"]`) as HTMLElement;
const idx = (key: string) => [...document.querySelectorAll('[data-ft-rc-row]')].findIndex((e) => e.getAttribute('data-ft-rc-row') === key);
const K1 = 'acc:AAA:BROWSE_PROJECTS:GROUP_DIRECT:g1', K2 = 'acc:BBB:BROWSE_PROJECTS:ANY_LOGGED_IN:-';

describe('access recertification screen', () => {
  it('closed until opened (nothing requested); with no observation it says UNKNOWN (not "nothing to recertify") and offers Observe', async () => {
    const calls: string[] = []; const w = journeyWorld(); document.body.innerHTML = ''; const root = wireOpsRecert(async (k, p) => { calls.push(k); return w.invoke(k, p, 1); }, document)!; expect(calls).toEqual([]);
    await open(root); expect(calls).toEqual(['ft_recertStatus_v1']); expect(q('ft-rc-unknown').textContent).toMatch(/UNKNOWN, not "nothing to recertify"/); expect(q('ft-rc-observe')).not.toBeNull();
    await click(q('ft-rc-observe')); expect(q('ft-rc-status').textContent).toMatch(/UNKNOWN|No committed deep run/);
  });
  it('shows observation completeness; decide by click (attributed); a revocation request is REVOKE_PENDING, never "done", until a LATER COMPLETE observation shows it absent (VERIFIED); an incomplete one stays UNKNOWN', async () => {
    const who = { n: 1 }; const w = journeyWorld(); w.clock.t = Date.parse('2026-12-01T10:00:00Z'); await observe(w, 'r1'); document.body.innerHTML = ''; const root = wireOpsRecert((k, p) => w.invoke(k, p, who.n), document)!; await open(root);
    expect(q('ft-rc-observation').textContent).toMatch(/COMPLETE \(every project evaluated/); expect(document.querySelectorAll('[data-ft-rc-row]')).toHaveLength(2); expect(rowOf(K1).textContent).toMatch(/Never certified/);
    (q(`ft-rc-outcome-${idx(K1)}`) as HTMLSelectElement).value = 'REVOKE_REQUESTED'; w.clock.t = Date.parse('2026-12-02T10:00:00Z'); await click(q(`ft-rc-decide-${idx(K1)}`)); expect(q('ft-rc-status').textContent).toMatch(/Revocation REQUESTED and recorded.*Nothing was changed in Jira/); expect(rowOf(K1).textContent).toMatch(/Revocation requested, NOT yet observed removed/); expect(q('ft-rc-summary').textContent).toMatch(/Revocations verified: 0/);
    w.clock.t = Date.parse('2026-12-04T10:00:00Z'); await observe(w, 'r2', run('r2', 'PARTIAL', 1, [proj('BBB', { anyLoggedIn: true })])); await click(q('ft-rc-observe')); w.clock.t = Date.parse('2026-12-04T12:00:00Z'); await click(q('ft-rc-observe'));
    expect(q('ft-rc-observation').textContent).toMatch(/INCOMPLETE.*UNKNOWN, never treated as absent/); expect(rowOf(K1).textContent).toMatch(/NOT yet observed removed/); expect(q('ft-rc-summary').textContent).toMatch(/NOT complete/);
    w.clock.t = Date.parse('2026-12-05T10:00:00Z'); await observe(w, 'r3', run('r3', 'EVALUATED', 0, [proj('BBB', { anyLoggedIn: true })])); w.clock.t = Date.parse('2026-12-06T10:00:00Z'); await click(q('ft-rc-observe'));
    expect(rowOf(K1).textContent).toMatch(/Revocation VERIFIED \(a later complete observation shows it absent\)/); expect(q('ft-rc-summary').textContent).toMatch(/Revocations verified: 1/); expect(q('ft-rc-observation').textContent).toMatch(/COMPLETE/);
  });
  it('risk acceptance: the decider sees no approve control; a DIFFERENT administrator approves it and the entitlement becomes RISK_ACCEPTED; the same administrator can never approve their own', async () => {
    const who = { n: 1 }; const w = journeyWorld(); await observe(w, 'r1'); document.body.innerHTML = ''; const root = wireOpsRecert((k, p) => w.invoke(k, p, who.n), document)!; await open(root);
    (q(`ft-rc-outcome-${idx(K2)}`) as HTMLSelectElement).value = 'ACCEPT_RISK'; await click(q(`ft-rc-decide-${idx(K2)}`)); expect(rowOf(K2).textContent).toMatch(/Due for review/); expect(rowOf(K2).textContent).toMatch(/waiting for a second administrator/); expect(document.querySelector('[id^="ft-rc-approve-"]')).toBeNull();
    who.n = 2; document.body.innerHTML = ''; const r2 = wireOpsRecert((k, p) => w.invoke(k, p, who.n), document)!; await open(r2); const ap = document.querySelector('[id^="ft-rc-approve-"]') as HTMLElement; expect(ap).not.toBeNull(); await click(ap);
    expect(q('ft-rc-status').textContent).toMatch(/approved by a second person/); expect(rowOf(K2).textContent).toMatch(/Risk accepted \(approved by a second person\)/); expect(document.querySelector('[id^="ft-rc-approve-"]')).toBeNull();
  });
  it('NEGATIVE: a refused request is shown as refused (not as success); an unreadable status says so and shows no rows; text is set with textContent (a hostile key is inert)', async () => {
    const w = journeyWorld(); await observe(w, 'r1', run('r1', 'EVALUATED', 0, [proj('<img src=x onerror=alert(1)>', { anyLoggedIn: true })])); document.body.innerHTML = ''; const root = wireOpsRecert((k, p) => w.invoke(k, p, 1), document)!; await open(root); expect(document.querySelectorAll('img')).toHaveLength(0);
    const c = w.call(1) as any; c.attribution = { state: 'X', persistable: false, storedActor: c.attribution.storedActor }; document.body.innerHTML = ''; const r2 = wireOpsRecert(async (k, p) => (k === 'ft_recertStatus_v1' ? w.invoke(k, p, 1) : { ok: false, code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' }), document)!; await open(r2);
    await click(document.querySelector('[id^="ft-rc-decide-"]') as HTMLElement); expect(q('ft-rc-status').textContent).toMatch(/Not recorded.*IDENTITY_PERSISTENCE_NOT_APPROVED/);
    document.body.innerHTML = ''; const r3 = wireOpsRecert(async () => ({ ok: false, code: 'X' }), document)!; await open(r3); expect(q('ft-rc-status').textContent).toMatch(/could not be read/); expect(document.querySelectorAll('[data-ft-rc-row]')).toHaveLength(0);
  });
});
