/** R77-L5, licensed variant: with the build switch ON (manifest.nonprod-licence.yml) the preflight keeps its licence wording, so the FREE-build neutral row is caused by the build switch and by nothing else. LOCAL_PROVEN only. */
import { describe, it, expect, vi } from 'vitest';
vi.mock('../../src/infra/enterprise/licenceBuildConfig', () => ({ LICENCE_FALLBACK_BUILD: Object.freeze({ enabled: true }) }));
import { makeAcceptance, LICENSE } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';

describe('R77-L5 licensed variant (build switch ON)', () => {
  it('the preflight LICENCE row for a never-licensed or lapsed installation keeps the licence wording and still never blocks the start', async () => {
    for (const lic of [undefined, LICENSE.expired]) {
      const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'licfixv', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never }); a.transport.script = 'ADMIN';
      const r = await a.call('ft_getCollectionPreflight_v1', {}, { accountId: 'SYN_admin', license: lic }); expect(r.ok).toBe(true);
      const l = r.data.checks.find((c: any) => c.id === 'LICENCE'); expect(l.blocksStart).toBe(false); expect(r.data.canStart).toBe(true);
      if (lic === undefined) expect(l).toMatchObject({ state: 'UNKNOWN', title: 'Licence state unknown' });   // a request that carries no licence object: the state cannot be established
      else { expect(l).toMatchObject({ state: 'READY', title: 'No active licence or trial' }); expect(l.nextStep).toMatch(/Manage apps/); expect(l.detail).toMatch(/paid/i); }   // the wording the FREE build no longer shows
    }
  });
});
