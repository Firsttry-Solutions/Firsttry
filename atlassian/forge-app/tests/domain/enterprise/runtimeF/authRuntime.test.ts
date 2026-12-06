/**
 * Runtime builder F / the authorisation runtime END TO END through the REAL registration entrypoint (registerEnterpriseModules) with the REAL Forge-adapter deps
 * (createForgeEnterpriseDeps) over the scale-harness doubles. Order under test: identity -> tenant -> administrator -> licence -> separation -> persistence gate.
 */
import { describe, it, expect } from 'vitest';
import { registerEnterpriseModules } from '../../../../src/resolvers/enterprise/registry';
import { createGuardHooks } from '../../../../src/infra/enterprise/guardHooks';
import { verifyAuthContext } from '../../../../src/domain/enterprise/decisions/authz';
import { makeFixture, scriptedTransport, manualTimers, request, licensedRequest, fakeResolver, CLOUD_A, CLOUD_B, T0, type FixtureOptions } from '../../../support/enterprise/runtime.mts';
import { makeDemoModule, newEffects } from '../../../support/enterprise/demoModule.mts';
import { syntheticInstallSecret } from '../../../support/enterprise/syntheticActors.mts';

const ON = { ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' };
function setup(o: FixtureOptions = {}, sep: Parameters<typeof makeDemoModule>[1] = 'DIFFERENT_ACTOR') {
  const fx = makeFixture(o); const effects = newEffects(); const r = fakeResolver();
  const logs: string[] = [];
  registerEnterpriseModules(r, [makeDemoModule(effects, sep)], fx.deps, createGuardHooks({ log: (l) => logs.push(l), error: (l) => logs.push(l) }));
  const writes = () => fx.world.kvs.rawKeys('ft:gov:v1:demo');
  return { fx, effects, r, call: (k: string, req: unknown) => r.defs[k](req) as Promise<any>, writes, logs };
}

describe('allowed path: a verified, licensed administrator receives a sealed request-scoped context', () => {
  it('the handler sees a context that verifies in ITS invocation only: another invocation (fresh key) and another tenant cannot verify it', async () => {
    const s = setup(); let seen: any;
    const m = makeDemoModule(newEffects()); const orig = m.resolvers.ft_demoCampaignRead_v1;
    const r = fakeResolver(); registerEnterpriseModules(r, [{ ...m, resolvers: { ...m.resolvers, ft_demoCampaignRead_v1: async (q, c) => { seen = c; return orig(q, c); } } }], s.fx.deps);
    expect(await r.defs.ft_demoCampaignRead_v1(licensedRequest('active'))).toMatchObject({ ok: true });
    expect(seen.auth).not.toBeNull(); expect(seen.auth.tenantId).toBe(CLOUD_A);
    expect(seen.auth.capabilities).toContain('VIEW_CAMPAIGNS'); expect(seen.auth.expiresAtMs - seen.auth.issuedAtMs).toBe(60_000);
    expect(verifyAuthContext(seen.auth, seen.verifier, T0 + 1).valid).toBe(true);
    expect(verifyAuthContext(seen.auth, seen.verifier, T0 + 60_000)).toMatchObject({ valid: false, reason: 'STALE_AUTHORITY' });
    // replay under a second invocation: its verifier has a different key and invocation id
    let seen2: any; const r2 = fakeResolver();
    registerEnterpriseModules(r2, [{ ...m, resolvers: { ...m.resolvers, ft_demoCampaignRead_v1: async (_q, c) => { seen2 = c; return { ok: true }; } } }], s.fx.deps);
    await r2.defs.ft_demoCampaignRead_v1(licensedRequest('active'));
    expect(verifyAuthContext(seen.auth, seen2.verifier, T0 + 1).valid).toBe(false);
    expect(verifyAuthContext(JSON.parse(JSON.stringify(seen.auth)), seen.verifier, T0 + 1).valid).toBe(true);   // a faithful copy in the same invocation is the same claims
    expect(verifyAuthContext({ ...seen.auth, tenantId: CLOUD_B }, seen.verifier, T0 + 1).valid).toBe(false);   // altered field
    expect(verifyAuthContext({ ...seen.auth, capabilities: ['APPROVE'] }, seen.verifier, T0 + 1).valid).toBe(false);
  });
  it('the authorisation actor is ephemeral while identity persistence is OFF: different in each invocation, never the stored actor, never the account id', async () => {
    const s = setup(); const actors: string[] = [];
    const m = makeDemoModule(newEffects()); const r = fakeResolver();
    registerEnterpriseModules(r, [{ ...m, resolvers: { ...m.resolvers, ft_demoAudit_v1: async (_q, c) => { actors.push(c.auth!.actor.ref!); expect(c.attribution).toMatchObject({ persistable: false, state: 'IDENTITY_PERSISTENCE_NOT_APPROVED', storedActor: { kind: 'NONE' } }); return { ok: true }; } } }], s.fx.deps);
    await r.defs.ft_demoAudit_v1(licensedRequest('active')); await r.defs.ft_demoAudit_v1(licensedRequest('active'));
    expect(actors[0]).not.toBe(actors[1]); expect(actors.join()).not.toContain('SYN_admin');
  });
});

describe('order and hostile paths', () => {
  it('identity first: no verified accountId (scheduled/queue/forged payload) is a plain FORBIDDEN, no Jira call, handler never runs', async () => {
    const s = setup();
    for (const req of [request({ accountId: null, license: { active: true } }), request({ accountId: 'unknown', license: { active: true } }), request({ accountId: null, license: { active: true }, payload: { accountId: 'SYN_admin_0001' }, top: { accountId: 'SYN_admin_0001' } })]) {
      expect(await s.call('ft_demoCampaignRead_v1', req)).toMatchObject({ ok: false, status: 'FORBIDDEN', debugCode: 'NO_IDENTITY' });
    }
    expect(s.fx.transport.calls()).toBe(0); expect(s.effects.calls).toEqual([]);
  });
  it('tenant second: missing, malformed, conflicting installation context (cross-tenant) is refused before the administrator probe; payload cloudId is ignored', async () => {
    const s = setup();
    for (const req of [request({ cloudId: null, license: { active: true } }), request({ cloudId: 'not-a-uuid', installContext: null, license: { active: true } }), request({ cloudId: CLOUD_A, installContext: `ari:cloud:jira::site/${CLOUD_B}`, license: { active: true } }), request({ cloudId: null, license: { active: true }, payload: { cloudId: CLOUD_A }, top: { cloudId: CLOUD_A } })]) {
      expect(await s.call('ft_demoCampaignRead_v1', req)).toMatchObject({ ok: false, status: 'FORBIDDEN', debugCode: 'TENANT_MISMATCH' });
    }
    expect(s.fx.transport.calls()).toBe(0); expect(s.effects.calls).toEqual([]);
  });
  it('administrator third: a non-administrator gets the same FORBIDDEN for every licence state and the licence is NEVER read (no entitlement detail leaks)', async () => {
    const s = setup({ transport: scriptedTransport('NOT_ADMIN') }); let reads = 0;
    const outs: unknown[] = [];
    for (const lic of [{ active: true }, { active: false }, undefined, { active: 'bad' }]) {
      const req = request({}); (req.context as any) = Object.defineProperty({ ...(req.context as object) }, 'license', { enumerable: true, get: () => { reads += 1; return lic; } });
      outs.push(await s.call('ft_demoConfigure_v1', req));
    }
    expect(reads).toBe(0);
    for (const o of outs) expect(o).toEqual(outs[0]);
    expect(outs[0]).toMatchObject({ ok: false, status: 'FORBIDDEN', debugCode: 'NOT_ADMINISTRATOR', retryable: false });
    expect(JSON.stringify(outs[0])).not.toMatch(/subscription|licen[sc]e|trial/i);
    expect(s.effects.calls).toEqual([]);
  });
  it('a failed or malformed check is retryable ADMIN_CHECK_UNAVAILABLE, NEVER FORBIDDEN, for 429, 5xx, throw, bad body, bad JSON and a timeout', async () => {
    for (const script of ['HTTP_429', 'HTTP_500', 'HTTP_503', 'THROWS', 'MALFORMED_BODY', 'BAD_JSON'] as const) {
      const s = setup({ transport: scriptedTransport(script) });
      expect(await s.call('ft_demoCampaignRead_v1', licensedRequest('active')), script).toMatchObject({ ok: false, status: 'PERMISSION_CHECK_UNAVAILABLE', retryable: true, errorCode: 'ADMIN_CHECK_UNAVAILABLE' });
      expect(s.effects.calls).toEqual([]);
    }
    const timers = manualTimers(); const hang = scriptedTransport('HANG');
    const s = setup({ transport: hang, timers, timeoutMs: 5000 });
    const p = s.call('ft_demoCampaignRead_v1', licensedRequest('active'));
    await new Promise((res) => setImmediate(res)); timers.fire();
    expect(await p).toMatchObject({ status: 'PERMISSION_CHECK_UNAVAILABLE', retryable: true, errorCode: 'ADMIN_CHECK_UNAVAILABLE' });
  });
  it('the same holds with FakeJira: a 429 (quota exhausted) is retryable, a non-admin invoker is FORBIDDEN, an admin is allowed; one request per call (no caching)', async () => {
    const s = setup(); const jira = s.fx.world.jira;
    const mk = () => setup({ world: s.fx.world, transport: { script: 'ADMIN', calls: () => 0, run: () => jira.asUser().requestJira('/rest/api/3/mypermissions?permissions=ADMINISTER') as never } });
    const a = mk(); expect(await a.call('ft_demoCampaignRead_v1', licensedRequest('active'))).toMatchObject({ ok: true });
    (s.fx.world.tenant as any).invokerIsAdmin = false;
    expect(await mk().call('ft_demoConfigure_v1', licensedRequest('active'))).toMatchObject({ status: 'FORBIDDEN', debugCode: 'NOT_ADMINISTRATOR' });   // revocation visible on the very next call
    (s.fx.world.tenant as any).invokerIsAdmin = true;
    s.fx.world.faults.jiraRateLimitAlways('quota', 60, /mypermissions/);
    expect(await mk().call('ft_demoCampaignRead_v1', licensedRequest('active'))).toMatchObject({ status: 'PERMISSION_CHECK_UNAVAILABLE', retryable: true });
  });
  it('exactly one probe request per call and nothing is cached across requests: a revocation between two calls is visible', async () => {
    const t = scriptedTransport('ADMIN'); const s = setup({ transport: t });
    expect((await s.call('ft_demoConfigure_v1', licensedRequest('active'))).ok).toBe(true); expect(t.calls()).toBe(1);   // decision + context share ONE answer
    t.script = 'NOT_ADMIN';
    expect(await s.call('ft_demoConfigure_v1', licensedRequest('active'))).toMatchObject({ debugCode: 'NOT_ADMINISTRATOR' }); expect(t.calls()).toBe(2);
  });
  it('client-controlled fields never grant anything: payload / top-level isAdmin, roles, license, tenant, actor are ignored', async () => {
    const s = setup({ transport: scriptedTransport('NOT_ADMIN') });
    const forged = { isAdmin: true, roles: ['APPROVER'], license: { active: true }, cloudId: CLOUD_A, actor: { kind: 'PSEUDONYM', ref: 'ap1_0123456789abcdef' }, capabilities: ['APPROVE'] };
    expect(await s.call('ft_demoApprove_v1', request({ license: { active: false }, payload: forged, top: forged }))).toMatchObject({ ok: false, status: 'FORBIDDEN' });
    expect(s.effects.calls).toEqual([]);
  });
  it('a throwing handler is the safe envelope and a failing audit/log never leaks the error message', async () => {
    const fx = makeFixture(); const r = fakeResolver(); const logs: string[] = [];
    const m = makeDemoModule(newEffects());
    registerEnterpriseModules(r, [{ ...m, resolvers: { ...m.resolvers, ft_demoAudit_v1: async () => { throw new Error('secret detail SYN_admin_0001'); } } }], fx.deps, createGuardHooks({ log: (l) => logs.push(l), error: (l) => logs.push(l) }));
    const out = await r.defs.ft_demoAudit_v1(licensedRequest('active'));
    expect(out).toMatchObject({ ok: false, status: 'ERROR' }); expect(JSON.stringify(out) + logs.join()).not.toContain('secret detail');
    expect(logs.join()).not.toContain('SYN_admin');
  });
});

describe('persistence gate: person-attributed writes are REFUSED while identity persistence is OFF; floor and reads are not', () => {
  it('OFF: a person-attributed write is IDENTITY_PERSISTENCE_NOT_APPROVED (administrator and licence already verified), handler and storage untouched; NONE keys still work', async () => {
    const s = setup();
    for (const k of ['ft_demoCampaignWrite_v1', 'ft_demoApprove_v1']) expect(await s.call(k, licensedRequest('active')), k).toMatchObject({ ok: false, status: 'IDENTITY_PERSISTENCE_NOT_APPROVED', retryable: false });
    expect(s.effects.calls).toEqual([]); expect(s.writes()).toEqual([]);
    expect(await s.call('ft_demoCampaignRead_v1', licensedRequest('active'))).toMatchObject({ ok: true });
    expect(await s.call('ft_demoDelete_v1', licensedRequest('undefined'))).toMatchObject({ ok: true });   // deletion (free floor) is never blocked by identity gating
  });
  it('OFF and not an administrator: the refusal is NOT shown (FORBIDDEN first), and unlicensed gets LICENSE_REQUIRED first', async () => {
    expect(await setup({ transport: scriptedTransport('NOT_ADMIN') }).call('ft_demoCampaignWrite_v1', licensedRequest('active'))).toMatchObject({ status: 'FORBIDDEN' });
    expect(await setup().call('ft_demoCampaignWrite_v1', licensedRequest('inactive'))).toMatchObject({ status: 'LICENSE_REQUIRED' });
  });
  it('ON without the per-install provider (not built): SECRET_UNAVAILABLE refusal, never regenerated', async () => {
    const s = setup({ env: ON });
    expect(await s.call('ft_demoCampaignWrite_v1', licensedRequest('active'))).toMatchObject({ ok: false, status: 'IDENTITY_SECRET_UNAVAILABLE' });
    expect(s.writes()).toEqual([]);
  });
  it('ON with a SYNTHETIC provider: the write succeeds, stores only the stable pseudonym, and no raw account id appears in any key or value', async () => {
    const s = setup({ env: ON, installSecret: syntheticInstallSecret('secret-A') });
    expect(await s.call('ft_demoCampaignWrite_v1', licensedRequest('active'))).toMatchObject({ ok: true });
    const key = s.writes()[0]; const stored = s.fx.world.kvs.rawGet(key) as any;
    expect(stored.by).toMatch(/^ap1_[0-9a-f]{16}$/);
    expect(JSON.stringify([key, stored])).not.toContain('SYN_admin'); expect(s.logs.join()).not.toContain('SYN_admin');
    const s2 = setup({ env: ON, installSecret: syntheticInstallSecret('secret-B') });
    await s2.call('ft_demoCampaignWrite_v1', licensedRequest('active'));
    expect((s2.fx.world.kvs.rawGet(s2.writes()[0]) as any).by).not.toBe(stored.by);
  });
});

describe('separation hook (last in the central decision) and role slots (hook only, never client)', () => {
  const approve = (sep: Parameters<typeof makeDemoModule>[1]) => setup({ env: ON, installSecret: syntheticInstallSecret('s') }, sep).call('ft_demoApprove_v1', licensedRequest('active'));
  it('DIFFERENT_ACTOR allows; SAME_ACTOR, UNKNOWN and a throwing hook are SELF_APPROVAL_PROHIBITED', async () => {
    expect(await approve('DIFFERENT_ACTOR')).toMatchObject({ ok: true });
    for (const x of ['SAME_ACTOR', 'UNKNOWN', 'THROWS'] as const) expect(await approve(x), x).toMatchObject({ ok: false, status: 'SELF_APPROVAL_PROHIBITED', retryable: false });
  });
  it('OFF: the persistence refusal is shown instead of a misleading separation error', async () => {
    expect(await setup({}, 'SAME_ACTOR').call('ft_demoApprove_v1', licensedRequest('active'))).toMatchObject({ status: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
  });
  it('an APPROVE key with no separation hook is always refused (fail closed)', async () => {
    const fx = makeFixture({ env: ON, installSecret: syntheticInstallSecret('s') }); const r = fakeResolver(); const m = makeDemoModule(newEffects());
    registerEnterpriseModules(r, [{ ...m, separation: {} }], fx.deps);
    expect(await r.defs.ft_demoApprove_v1(licensedRequest('active'))).toMatchObject({ status: 'SELF_APPROVAL_PROHIBITED' });
  });
  it('role slots come only from the hook (stored assignments read at issue time, only for a persistable actor); an administrator also holds every delegated slot; invalid slots fail closed; the payload cannot add roles', async () => {
    let calls = 0; let slots: unknown = ['REVIEWER'];
    const seen: any[] = []; const fx = makeFixture({ env: ON, installSecret: syntheticInstallSecret('s'), roleSlots: () => { calls += 1; return slots as never; } });
    const r = fakeResolver(); const m = makeDemoModule(newEffects());
    registerEnterpriseModules(r, [{ ...m, resolvers: { ...m.resolvers, ft_demoAudit_v1: async (_q, c) => { seen.push(c.auth); return { ok: true }; } } }], fx.deps);
    await r.defs.ft_demoAudit_v1(licensedRequest('active', { payload: { roles: ['APPROVER'] }, top: { roles: ['APPROVER'] } }));
    expect(seen[0].roles).toEqual(['APPROVER', 'AUDITOR', 'EXCEPTION_MANAGER', 'REMEDIATION_MANAGER', 'REVIEWER']); expect(calls).toBe(1);   // administrator: implied slots (the payload added nothing)
    (fx.transport as any).script = 'NOT_ADMIN';
    expect(await r.defs.ft_demoAudit_v1(licensedRequest('active'))).toMatchObject({ status: 'FORBIDDEN', debugCode: 'ROLE_NOT_ASSIGNED' });   // a REVIEWER slot does not carry the audit capability
    expect(calls).toBe(2);   // the hook is consulted for a delegate too (fresh read, no cache)
    (fx.transport as any).script = 'ADMIN'; slots = ['ADMINISTRATOR'];
    expect(await r.defs.ft_demoAudit_v1(licensedRequest('active'))).toMatchObject({ status: 'PERMISSION_CHECK_UNAVAILABLE', retryable: true });
    const off = makeFixture({ roleSlots: () => { calls += 1; return ['REVIEWER']; } }); const r2 = fakeResolver(); registerEnterpriseModules(r2, [makeDemoModule(newEffects())], off.deps);
    await r2.defs.ft_demoAudit_v1(licensedRequest('active')); expect(calls).toBe(3);   // +1 from the invalid-slot call above, +0 here: identity OFF never reaches the hook
  });
});
