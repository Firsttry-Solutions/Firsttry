/** R76f: the FREE configuration (production manifest, no licensing block; generated build config false) through the same real resolver entry: no License API call ever, premium refused with an explicit reason, free floor intact. */
import { describe, it, expect } from 'vitest';
import { makeFixture, fakeResolver, request, LICENSE } from '../../support/enterprise/runtime.mts';
import { syntheticInstallSecret } from '../../support/enterprise/syntheticActors.mts';
import { createForgeEnterpriseDeps } from '../../../src/infra/enterprise/deps';
import { registerEnterpriseModules, type EnterpriseResolverModule } from '../../../src/resolvers/enterprise/registry';
import { ENTERPRISE_MODULES } from '../../../src/resolvers/enterprise/modules';
import { LICENCE_FALLBACK_BUILD } from '../../../src/infra/enterprise/licenceBuildConfig';
const stub = (m: EnterpriseResolverModule): EnterpriseResolverModule => ({ ...m, resolvers: Object.fromEntries(Object.keys(m.resolvers).map((k) => [k, async () => ({ ok: true, status: 'OK' })])) });
describe('free configuration', () => {
  it('build switch false; absent context licence = documented "no licence" (LICENSE_REQUIRED), never a request; free floor and stored evidence available; a context licence is honoured', async () => {
    expect(LICENCE_FALLBACK_BUILD.enabled).toBe(false);
    const fx = makeFixture({ env: { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }, installSecret: syntheticInstallSecret('synthetic-install-secret-free') }); let calls = 0;
    const deps = createForgeEnterpriseDeps({ ...fx.ports, licenceRequest: (async () => { calls++; throw new Error('must not be called'); }) as never });
    const r = fakeResolver(); registerEnterpriseModules(r, ENTERPRISE_MODULES.map(stub), deps);
    expect(await r.defs.ft_campCreateCampaign_v1(request({}))).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED', licenceCode: 'LICENSE_REQUIRED' });
    expect((await r.defs.ft_startCollectionJob_v1(request({}))).ok).toBe(true); expect((await r.defs.ft_campList_v1(request({}))).ok).toBe(true); expect((await r.defs.ft_exportOpen_v1(request({}))).ok).toBe(false);   // never licensed: pack v5 is the paid variant
    expect((await r.defs.ft_campCreateCampaign_v1(request({ license: LICENSE.active }))).ok).toBe(true); expect(calls).toBe(0);
  });
});
