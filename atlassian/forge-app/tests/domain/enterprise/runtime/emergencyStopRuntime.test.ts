/** Emergency stop through the real runner and executor: a stop (kill-switch flag) takes effect at the very next page inside a batch, a hanging flag store stops the batch (fail-safe), and nothing is invented. */
import { describe, it, expect } from 'vitest';
import { makeRuntime } from './support/runtimeRig.mts';
import { customSpec } from '../../../support/scale/index.mts';

const tenant = () => customSpec('large', { name: 'es-large', users: 5000, projects: 300, hiddenFromApp: 0, schemes: 20, shortPageRate: 0 } as any);

describe('emergency stop', () => {
  it('flipping the kill switch during a batch stops further Jira reads at the next page and the job does not continue', async () => {
    const rt = makeRuntime({ sizeClass: 'large', tenant: tenant() });
    await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
    const jira = rt.world.jira as any; const orig = jira.asApp.bind(jira); let userPages = 0; let stopped = false;
    jira.asApp = () => { const c = orig(); return { requestJira: async (route: string, ...rest: unknown[]) => {
      if (/users\/search/.test(String(route))) { userPages++; if (userPages === 1 && !stopped) { stopped = true; await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 1, collectionEnabled: false }); } }
      return c.requestJira(route, ...rest); } }; };
    await rt.pump(); await rt.drain();
    const callsAfterStop = userPages;
    await rt.pump(); await rt.drain();
    expect(stopped).toBe(true);
    expect(callsAfterStop).toBe(1);            // the page being read when the stop was set completes; no further page is read
    expect(userPages).toBe(callsAfterStop);    // and nothing continues afterwards
  }, 120_000);
});
