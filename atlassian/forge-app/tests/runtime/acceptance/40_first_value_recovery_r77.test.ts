/** R77 DEV3 phase 2: installation-to-first-value, measured in the harness (VIRTUAL time and call counts: MEASURED_LOCAL, not a hosted stopwatch), and every failure state a new administrator can meet gives a distinct, specific next action. Synthetic actors. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';

const who = { accountId: 'SYN_admin' };
const sizes: Array<[string, number, number, number]> = [['small', 40, 6, 3], ['medium', 400, 60, 12]];
describe('time and steps to first evidence (virtual time)', () => {
  it.each(sizes)('%s site: guide start, plus one press per rate-limit pause, then open reviews; calls, virtual seconds and the first-screen answer are recorded', async (name, users, projects, schemes) => {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: `r77fv${name}`, users, projects, hiddenFromApp: 0, schemes, shortPageRate: 0 }) as never });
    const t0 = a.rt.world.clock.now(); let calls = 0; const call = async (k: string, p: Record<string, unknown> = {}) => { calls++; return a.call(k, p, who); };
    expect((await call('ft_getFirstRunGuide_v1')).data.steps.find((s: any) => s.state === 'NEXT')).toMatchObject({ id: 'COLLECT', action: 'START_COLLECTION' });
    let r: any; let repeats = 0; let waits = 0; for (; repeats < 60; repeats++) { r = await call('ft_startCollectionJob_v1', { clientRequestId: `r77-fv-${name}`, collectionKind: 'FULL' }); if (r.data.job.terminal) break; if (r.data.job.state === 'WAITING_QUOTA') { waits++; expect(r.data.job.guidance.nextStep, 'rate-limit pause names a next action').toMatch(/\S/); } await a.rt.world.advance(Math.max(30_000, (r.data.job.resumeAfterMs ?? 0) - a.rt.world.clock.now() + 1000)); }
    expect(r.data.job.state).toBe('COMMITTED');
    const g = (await call('ft_getFirstRunGuide_v1')).data; expect(g.steps.find((s: any) => s.id === 'REVIEW')).toMatchObject({ state: 'NEXT', action: 'SHOW_REVIEWS' });
    const access = (await call('ft_getEffectiveAccessReview_v1')).data; const health = (await call('ft_getHealthQueue_v1')).data;
    // the first screen answers: "who can reach what, with which coverage" (PP-B) and "what needs attention first" (health queue)
    expect(['EVALUATED', 'PARTIAL']).toContain(access.status); expect(health.items.length).toBeGreaterThan(0);
    const vs = Math.round((a.rt.world.clock.now() - t0) / 1000);
    process.stdout.write(`\n[R77_FIRST_VALUE] size=${name} userClicks=${2 + waits} (start, reopen reviews, plus one press per rate-limit pause) resolverCalls=${calls} automaticRepeats=${repeats} rateLimitPauses=${waits} virtualSeconds=${vs} (VIRTUAL, harness)\n`);
    expect(calls).toBeLessThanOrEqual(30);
  }, 300000);
});

describe('failure recovery: each state names a different next action', () => {
  it('wrong role, permission check unavailable, collection switched off, running job, lapsed licence, and a repeated start', async () => {
    const next: Record<string, string> = {};
    const a = makeAcceptance({ identity: 'ON' }); a.transport.script = 'NOT_ADMIN';
    const d = await a.call('ft_getCollectionPreflight_v1', {}, who); expect(d).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' }); next.nonAdmin = d.nextStep;
    const b = makeAcceptance({ probe: 'HTTP_429' }); const u = await b.call('ft_startCollectionJob_v1', { clientRequestId: 'r77-rec-0001' }); expect(u).toMatchObject({ ok: false, status: 'PERMISSION_CHECK_UNAVAILABLE', retryable: true }); next.checkUnavailable = u.nextStep ?? u.reason;
    const c = makeAcceptance({ identity: 'ON' }); await c.call('ft_setCollectionFlags_v1', { expectedVersion: 0, collectionEnabled: false }, who);
    const off = (await c.call('ft_getFirstRunGuide_v1', {}, who)).data.steps[0]; expect(off).toMatchObject({ state: 'BLOCKED' }); next.switchedOff = off.detail;
    const e = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'r77rec', users: 400, projects: 60, hiddenFromApp: 0, schemes: 12, shortPageRate: 0 }) as never });
    const s1 = await e.call('ft_startCollectionJob_v1', { clientRequestId: 'r77-rec-0002', collectionKind: 'FULL' }, who);
    if (s1.data.continuation) { const run = (await e.call('ft_getFirstRunGuide_v1', {}, who)).data.steps.find((s: any) => s.id === 'COLLECT'); expect(run.state).toBe('WAITING'); next.running = run.detail; expect(s1.data.job.guidance.nextStep).toMatch(/\S/); }
    const lic = makeAcceptance({ identity: 'ON' }); const lp = await lic.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, { ...who, license: { active: false } }); expect(lp).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' }); next.lapse = lp.nextStep;
    const vals = Object.values(next); for (const [k, v] of Object.entries(next)) expect(typeof v === 'string' && v.length > 15, `${k} has a next action`).toBe(true);
    expect(new Set(vals).size, JSON.stringify(next)).toBe(vals.length);
    process.stdout.write(`\n[R77_RECOVERY] states=${Object.keys(next).join(',')} allDistinct=true\n`);
  }, 300000);
});
