/**
 * R76f: the STALE / UNAVAILABLE / MISSING resolver paths are REACHABLE in the commercial configuration. The REAL resolver entry (registerEnterpriseModules -> central guard -> createForgeEnterpriseDeps) is
 * driven with the licence build config GENERATED from the licensing-enabled manifest (manifest.nonprod-licence.yml, through tools/gen_licence_build_config.mjs `licensingEnabledOf`), no context licence,
 * and a simulated License API (SIMULATED state: not a hosted API response, not production evidence). Handlers are stubs so only the guard is under test.
 * The free configuration (production manifest, no licensing block) runs the same requests: it never calls the API and refuses premium work.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

vi.mock('../../../src/build/licenceBuild.gen', async () => {
  const { readFileSync: rf } = await import('node:fs'); const { join: j } = await import('node:path');
  const APP = j(__dirname, '../../..'); const g: any = await import(j(APP, 'tools', 'gen_licence_build_config.mjs'));
  return { MANIFEST_LICENSING_ENABLED: g.licensingEnabledOf(rf(j(APP, 'manifest.nonprod-licence.yml'), 'utf8')) };
});

import { makeFixture, fakeResolver, request, LICENSE } from '../../support/enterprise/runtime.mts';
import { syntheticInstallSecret } from '../../support/enterprise/syntheticActors.mts';
import { createForgeEnterpriseDeps } from '../../../src/infra/enterprise/deps';
import { registerEnterpriseModules, type EnterpriseResolverModule } from '../../../src/resolvers/enterprise/registry';
import { ENTERPRISE_MODULES } from '../../../src/resolvers/enterprise/modules';
import { LICENCE_FALLBACK_BUILD } from '../../../src/infra/enterprise/licenceBuildConfig';
import { MANIFEST_LICENSING_ENABLED } from '../../../src/build/licenceBuild.gen';

const APP = join(__dirname, '../../..'); const MIN = 60_000;
const stub = (m: EnterpriseResolverModule): EnterpriseResolverModule => ({ ...m, resolvers: Object.fromEntries(Object.keys(m.resolvers).map((k) => [k, async () => ({ ok: true, status: 'OK', stub: k })])) });
const ok = (data: unknown) => ({ status: 200, json: async () => ({ results: [{ appId: 'a1', data }] }) });
const http = (status: number, retryAfter: string | null = null) => ({ status, headers: { get: (n: string) => (n === 'Retry-After' ? retryAfter : null) }, json: async () => ({}) });

function commercial(responses: any[]) {
  const fx = makeFixture({ env: { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }, installSecret: syntheticInstallSecret('synthetic-install-secret-fresh') });
  let calls = 0; let until = 0;
  const licenceRequest = (async () => { calls++; const r = responses[Math.min(calls - 1, responses.length - 1)]; if (r instanceof Error) throw r; return r; }) as never;
  const licenceCoordinator = { reserve: async (n: number, w: number) => { if (n < until) return { ok: false as const }; until = n + w; return { ok: true as const, token: 't' }; }, extend: async (_t: string, u: number) => { until = Math.max(until, u); } };
  // NO `licenceBuild` is passed: deps.ts must take the manifest-GENERATED build config by itself
  const deps = createForgeEnterpriseDeps({ ...fx.ports, licenceRequest, licenceCoordinator });
  const r = fakeResolver(); registerEnterpriseModules(r, ENTERPRISE_MODULES.map(stub), deps);
  return { fx, calls: () => calls, call: (key: string, o: Record<string, unknown> = {}) => r.defs[key](request(o)) as Promise<any> };
}

describe('the commercial configuration is the one generated from the licensing-enabled manifest', () => {
  it('the generated constant is true, the shipped build config follows it, and its manifest / build digests differ from the free (production) configuration', async () => {
    const g: any = await import(join(APP, 'tools', 'gen_licence_build_config.mjs'));
    const prod = readFileSync(join(APP, 'manifest.yml'), 'utf8'); const nonprod = readFileSync(join(APP, 'manifest.nonprod-licence.yml'), 'utf8');
    expect(g.licensingEnabledOf(nonprod)).toBe(true); expect(g.licensingEnabledOf(prod)).toBe(false);
    expect(MANIFEST_LICENSING_ENABLED).toBe(true); expect(LICENCE_FALLBACK_BUILD.enabled).toBe(true);
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    expect(sha(nonprod)).not.toBe(sha(prod)); expect(sha(g.render(true, 'manifest.nonprod-licence.yml'))).not.toBe(sha(g.render(false, 'manifest.yml')));   // separate manifest and build digests
  });
});

describe('resolver, commercial configuration, no context licence: the evidence ladder is reachable end to end', () => {
  it('fresh observation -> new premium work allowed, ONE API call for many invocations; past the TTL with the API failing -> STALE (LICENCE_STALE: new work refused, continuation + reads + export allowed); beyond the window -> UNAVAILABLE; API back -> allowed again', async () => {
    const w = commercial([ok({ active: true, isEvaluation: false }), http(500), http(500), ok({ active: true, isEvaluation: false })]);
    for (let i = 0; i < 10; i++) expect((await w.call('ft_campCreateCampaign_v1')).ok, `fresh ${i}`).toBe(true);
    expect(w.calls()).toBe(1);   // never one License API call per resolver invocation
    w.fx.clock.advance(65 * MIN);   // past the 1 h TTL: one refresh attempt fails (500), the cached answer is served STALE
    expect(await w.call('ft_campCreateCampaign_v1')).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED', licenceCode: 'LICENCE_STALE', recoveryCode: 'RETRY' });
    expect((await w.call('ft_recordDecision_v1')).ok).toBe(true);   // CONTINUE_AUTHORISED_WORK in the stale window
    expect((await w.call('ft_campList_v1')).ok).toBe(true); expect((await w.call('ft_exportOpen_v1')).ok).toBe(true); expect((await w.call('ft_startCollectionJob_v1')).ok).toBe(true);
    expect(w.calls()).toBe(2);
    w.fx.clock.advance(40 * MIN);   // beyond TTL + 30 min
    expect(await w.call('ft_campCreateCampaign_v1')).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED', licenceCode: 'LICENCE_UNAVAILABLE' });
    expect((await w.call('ft_recordDecision_v1')).ok).toBe(false); expect((await w.call('ft_campList_v1')).ok).toBe(true); expect((await w.call('ft_exportOpen_v1')).ok).toBe(true);
    w.fx.clock.advance(10 * MIN);   // recovery
    expect((await w.call('ft_campCreateCampaign_v1')).ok).toBe(true); expect(w.calls()).toBe(4);
  });
  it('429 on first contact: UNAVAILABLE (not unlicensed, not active); Retry-After is honoured (no request inside it); recovery afterwards', async () => {
    const w = commercial([http(429, '900'), ok({ active: true })]);
    expect(await w.call('ft_campCreateCampaign_v1')).toMatchObject({ ok: false, licenceCode: 'LICENCE_UNAVAILABLE' });
    w.fx.clock.advance(8 * MIN); expect((await w.call('ft_campCreateCampaign_v1')).ok).toBe(false); expect(w.calls()).toBe(1);
    w.fx.clock.advance(10 * MIN); expect((await w.call('ft_campCreateCampaign_v1')).ok).toBe(true); expect(w.calls()).toBe(2);
  });
  it('the platform context licence wins and no request is made; an explicit lapse in the context is a lapse (EXPIRED / INACTIVE), not unavailable', async () => {
    const w = commercial([ok({ active: true })]);
    expect((await w.call('ft_campCreateCampaign_v1', { license: LICENSE.active })).ok).toBe(true);
    expect(await w.call('ft_campCreateCampaign_v1', { license: LICENSE.expired })).toMatchObject({ ok: false, licenceCode: 'LICENCE_EXPIRED' });
    expect(await w.call('ft_campCreateCampaign_v1', { license: LICENSE.inactive })).toMatchObject({ ok: false, licenceCode: 'LICENCE_INACTIVE' });
    expect(await w.call('ft_campCreateCampaign_v1', { license: LICENSE.malformed })).toMatchObject({ ok: false, licenceCode: 'LICENCE_MALFORMED' });
    expect(w.calls()).toBe(0);
  });
  it('a client-supplied licence (payload or top-level) never counts; the API is the only other source', async () => {
    const w = commercial([http(500)]);
    expect(await w.call('ft_campCreateCampaign_v1', { payload: { license: { active: true } }, top: { license: { active: true } } })).toMatchObject({ ok: false, licenceCode: 'LICENCE_UNAVAILABLE' });
  });
  it('a non-administrator learns nothing and triggers no License API call', async () => {
    const w = commercial([ok({ active: true })]); w.fx.transport.script = 'NOT_ADMIN';
    expect(await w.call('ft_campCreateCampaign_v1')).toMatchObject({ ok: false, status: 'FORBIDDEN' }); expect(w.calls()).toBe(0);
  });
});
