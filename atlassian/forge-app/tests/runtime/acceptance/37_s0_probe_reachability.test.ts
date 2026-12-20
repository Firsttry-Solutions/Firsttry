/**
 * S0 probe (NON-PRODUCTION variants) through the REAL guard: registered with registerEnterpriseModules(declareWiring(...)) it is reachable by a Jira administrator in EVERY licence state, including with licensing enabled and the licence
 * inactive/expired/never licensed (VIEW_EVIDENCE is the free floor), refused for a non-administrator, and still refuses without the trusted-context binding. Label: LOCALLY_REACHABLE (a source test; not hosted).
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { registerEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { LICENCE_FALLBACK_BUILD } from '../../../src/infra/enterprise/licenceBuildConfig';
import { createS0Module } from '../../../variants/s0-scope-probe/s0Module';

const APP = 'aaaaaaaa-1111-2222-3333-444444444444'; const INST = 'bbbbbbbb-1111-2222-3333-444444444444'; const H = 'e'.repeat(64);
const ENV = { FT_S0_PROBE: 'ON', FT_S0_SYNTHETIC_SITE: 'CONFIRMED', FT_S0_INSTALLATION: INST };
const STATES = ['active', 'trial', 'inactive', 'expired', 'undefined', 'malformed'] as const;
function world(licensing: boolean, env: Record<string, string> = ENV, ctx: object = {}) {
  const a = makeAcceptance({ identity: 'OFF', ...(licensing ? { licenceWiring: { licenceBuild: { ...LICENCE_FALLBACK_BUILD, enabled: true } } } : {}) } as never); const calls: string[] = [];
  const mod = createS0Module({ ports: () => ({ sleep: async () => {}, transport: async (_p, r) => { calls.push(`${r.method} ${r.path}`); return { status: 200, json: [] }; } }), build: () => ({ schema: 'ft.s0-build/1', label: 'baseline', variant: 's0-scope-probe-baseline', environment: 'development', appId: APP, implSha256: H, scopesSha256: H }), context: () => ({ appId: APP, environmentType: 'DEVELOPMENT', installationId: INST, cloudId: 'c1', appVersion: '1.0', ...ctx }) });
  const deps = { ...a.deps, flagEnv: () => env } as typeof a.deps; expect(deps.licensingEnabled).toBe(licensing);
  registerEnterpriseModules({ define: (k: string, f: unknown) => { a.defs[k] = f as never; } } as never, [declareWiring(mod)], deps);
  return { a, calls };
}
const body = { probeId: 'application-role', principal: 'app' };
describe('ft_s0Probe_v1 through the shared guard', () => {
  for (const licensing of [false, true]) it.each(STATES)(`licensing build=${licensing}, licence %s: an administrator reaches the probe (free floor, no licence gate)`, async (st) => {
    const { a, calls } = world(licensing); a.transport.script = 'ADMIN';
    const r = await a.call('ft_s0Probe_v1', body, { accountId: 'SYN_admin', license: LICENSE[st] });
    expect(r, JSON.stringify(r).slice(0, 300)).toMatchObject({ ok: true, binding: { label: 'baseline' } }); expect(calls).toEqual(['GET /rest/api/3/applicationrole']);
  }, 60000);
  it('a non-administrator is refused by the guard and the handler (and so any Jira request) never runs', async () => {
    const { a, calls } = world(true); a.transport.script = 'NOT_ADMIN';
    const r = await a.call('ft_s0Probe_v1', body, { accountId: 'SYN_user', license: LICENSE.active }); expect(r).toMatchObject({ ok: false, status: 'FORBIDDEN' }); expect(calls).toEqual([]);
  });
  it('an unverifiable administrator check (permission service failing) is not an allow', async () => {
    const { a, calls } = world(true); a.transport.script = 'HTTP_500';
    const r = await a.call('ft_s0Probe_v1', body, { accountId: 'SYN_admin', license: LICENSE.active }); expect(r.ok).toBe(false); expect(calls).toEqual([]);
  });
  it('an administrator is still refused without the owner binding (flags, production environment, other installation) and nothing is requested', async () => {
    for (const [env, ctx, code] of [[{}, {}, 'S0_NOT_ENABLED'], [ENV, { environmentType: 'PRODUCTION' }, 'S0_ENVIRONMENT_NOT_ALLOWED'], [ENV, { installationId: 'cccccccc-1111-2222-3333-444444444444' }, 'S0_INSTALLATION_NOT_AUTHORISED'], [{ ...ENV, FT_S0_INSTALLATION: '' }, {}, 'S0_INSTALLATION_NOT_AUTHORISED']] as const) {
      const { a, calls } = world(false, env as Record<string, string>, ctx); a.transport.script = 'ADMIN';
      expect(await a.call('ft_s0Probe_v1', body, { accountId: 'SYN_admin', license: LICENSE.active })).toMatchObject({ ok: false, code }); expect(calls).toEqual([]);
    }
  });
});
