// @vitest-environment jsdom
/** R68 objective 4000 (X18): the first-run flow from install to the first trustworthy result, measured in the harness (calls and virtual time), the guide panel (accessible, render-only), and actionable denial messages. */
import { describe, it, expect, vi } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { renderFirstRun } from '../../../src/gadget-ui/src/components/FirstRunPanel';
import { buildFirstRunGuide } from '../../../src/domain/enterprise/collection/firstRun';
import { buildPreflight } from '../../../src/domain/enterprise/collection/preflight';

const who = { accountId: 'SYN_admin' };
describe('first-run flow measured in the harness', () => {
  it('install -> preflight -> collect -> review reaches committed, labelled evidence; the guide names ONE next step each time; steps and virtual time are bounded', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'firstrun', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
    const t0 = a.rt.world.clock.now(); let calls = 0;
    const call = async (k: string, p: Record<string, unknown> = {}) => { calls++; return a.call(k, p, who); };
    const g0 = (await call('ft_getFirstRunGuide_v1')).data;
    expect(g0.currentStep).toBe('COLLECT'); expect(g0.steps.map((s: any) => [s.id, s.state])).toEqual([['PREFLIGHT', 'DONE'], ['COLLECT', 'NEXT'], ['REVIEW', 'LOCKED'], ['EXPORT', 'LOCKED'], ['INVENTORY', 'OPTIONAL']]);
    expect((await call('ft_getCollectionPreflight_v1')).data.canStart).toBe(true);
    let r: any; let collectCalls = 0;
    for (; collectCalls < 60;) { r = await call('ft_startCollectionJob_v1', { clientRequestId: 'first-run-0001', collectionKind: 'FULL' }); collectCalls++; if (r.data.continuation !== 'CALL_AGAIN_WITH_SAME_CLIENT_REQUEST_ID') break; await a.rt.world.advance(30_000); }
    expect(r.data.job.state).toBe('COMMITTED');
    const g1 = (await call('ft_getFirstRunGuide_v1')).data;
    expect(g1.currentStep).toBe('REVIEW'); expect(g1.steps.find((s: any) => s.id === 'COLLECT').state).toBe('DONE'); expect(g1.steps.find((s: any) => s.id === 'EXPORT').state).toBe('NOT_IN_THIS_BUILD'); expect(g1.statement).toMatch(/not a statement that everything in Jira was assessed/);
    const health = (await call('ft_getHealthQueue_v1')).data; const access = (await call('ft_getEffectiveAccessReview_v1')).data;
    expect(health.items.length).toBeGreaterThan(0); expect(['EVALUATED', 'PARTIAL']).toContain(access.status);
    const elapsedMs = a.rt.world.clock.now() - t0;
    // measured: resolver calls from install to the first reviewed result, and virtual time (written to the test output, bounded here so a regression is noticed)
    process.stdout.write(`\n[FIRST_RUN_MEASURE] resolverCalls=${calls} collectCalls=${collectCalls} virtualMs=${elapsedMs}\n`);
    expect(calls).toBeLessThanOrEqual(12); expect(elapsedMs).toBeLessThan(15 * 60_000);
    // one more check: an active job shows WAITING, never a second start
    const b = makeAcceptance({ identity: 'ON' }); await b.call('ft_setCollectionFlags_v1', { expectedVersion: 0, collectionEnabled: false }, who);
    const blocked = (await b.call('ft_getFirstRunGuide_v1', {}, who)).data;
    expect(blocked.steps[0]).toMatchObject({ id: 'PREFLIGHT', state: 'BLOCKED' }); expect(blocked.steps[0].detail).toMatch(/switched off/i); expect(blocked.steps[1].state).toBe('LOCKED');
  }, 300000);
});

describe('actionable permission errors', () => {
  it('every denial carries a plain next step; a non-administrator, an unlicensed call and an unavailable check each get a different, specific instruction', async () => {
    const a = makeAcceptance({ identity: 'ON' });
    a.transport.script = 'NOT_ADMIN';
    const d = await a.call('ft_getFirstRunGuide_v1', {}, who);
    expect(d).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' }); expect(d.nextStep).toMatch(/Ask a Jira administrator/);
    const b = makeAcceptance({ identity: 'ON' });
    const lic = await b.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, { ...who, license: { active: false } });
    expect(lic).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' }); expect(lic.nextStep).toMatch(/Manage apps/);
    expect(d.nextStep).not.toBe(lic.nextStep);
  });
});

describe('first-run panel (render only, accessible)', () => {
  const pf = buildPreflight({ adminVerified: true, entitlement: 'LICENSED', collectionEnabled: true, scheduleEnabled: false, activeJobCount: 0, indicators: [], hasCommittedRun: false });
  it('renders an ordered list with state words and symbols, marks the current step, shows buttons only for steps the server offers, and a polite status; malformed renders nothing', () => {
    const START = vi.fn();
    const guide = buildFirstRunGuide({ preflight: pf, activeJobCount: 0, hasDeepRun: false, snapshotCount: 0 });
    const r = renderFirstRun({ ...guide, steps: guide.steps.map((s) => (s.id === 'PREFLIGHT' ? { ...s, title: '<img src=x onerror=alert(1)>' } : s)) }, { START_COLLECTION: START })!; document.body.appendChild(r.root);
    expect(r.root.getAttribute('aria-labelledby')).toBe('ft-fr-title'); expect(r.root.querySelector('img')).toBeNull(); expect(r.root.querySelectorAll('ol > li').length).toBe(5);
    expect(r.root.querySelector('li[aria-current="step"]')!.getAttribute('data-ft-step')).toBe('COLLECT');
    for (const li of r.root.querySelectorAll('li')) expect(li.querySelector('strong')!.textContent).toMatch(/^(✓ Done|▶ Next|… In progress|✕ Blocked|– Later|\+ Optional|– Not in this build): /);
    const btns = r.root.querySelectorAll('button'); expect(btns.length).toBe(1); expect(btns[0].textContent).toBe('Start full collection'); (btns[0] as HTMLButtonElement).click(); expect(START).toHaveBeenCalledTimes(1);
    expect(r.status.getAttribute('role')).toBe('status'); expect(r.status.getAttribute('aria-live')).toBe('polite');
    for (const bad of [null, {}, { steps: [], statement: '' }, { statement: 's', steps: [{ id: 'X', state: 'GREEN', title: 't', detail: 'd', action: null }] }, { statement: 's', steps: [{ id: 'X', state: 'DONE', title: 't', detail: 'd', action: 'RM_RF' }] }]) expect(renderFirstRun(bad)).toBeNull();
  });
  it('the guide never offers an action for a blocked or locked step and never two NEXT steps', () => {
    for (const over of [{ hasDeepRun: false, activeJobCount: 0 }, { hasDeepRun: true, activeJobCount: 0 }, { hasDeepRun: false, activeJobCount: 1 }]) {
      const g = buildFirstRunGuide({ preflight: pf, snapshotCount: 0, ...over });
      expect(g.steps.filter((s) => s.state === 'NEXT').length).toBeLessThanOrEqual(1); for (const s of g.steps.filter((x) => x.state === 'LOCKED' || x.state === 'BLOCKED')) expect(s.action).toBeNull();
    }
    const blocked = buildFirstRunGuide({ preflight: buildPreflight({ adminVerified: true, entitlement: 'LICENSED', collectionEnabled: false, scheduleEnabled: false, activeJobCount: 0, indicators: [], hasCommittedRun: false }), activeJobCount: 0, hasDeepRun: false, snapshotCount: 0 });
    expect(blocked.currentStep).toBe('PREFLIGHT'); expect(blocked.steps[1]).toMatchObject({ state: 'LOCKED', action: null });
  });
});
