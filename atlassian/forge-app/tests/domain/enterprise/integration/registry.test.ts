/**
 * R66: enterprise resolver registry, the licensed-capability guard and the Forge adapter shells. Hostile paths: unclassified keys, orphan classifications, public
 * class, duplicate and shipped-key collisions, tier/class disagreement, atomic registration, a throwing decision, a throwing handler, an unwired port.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  enterpriseGaps, registerEnterpriseModules, validateEnterpriseModules, enterpriseClassificationRows, EnterpriseRegistrationError, type EnterpriseDeps, type EnterpriseResolverModule,
} from '../../../../src/resolvers/enterprise/registry';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';
import { createLicensedAdminOnly, createCapabilityGuard, denialEnvelope } from '../../../../src/resolvers/enterprise/licensedAdminOnly';
import { createForgeEnterpriseDeps, EnterpriseAdapterNotWiredError } from '../../../../src/infra/enterprise/deps';
import { AUTH_DENIAL_REASONS, ADMIN_CHECK_DENIAL, ADMIN_CHECK_IS_VERDICT, ADMIN_CHECKS, type AuthDecision, type Capability } from '../../../../src/domain/enterprise/sharedContracts';
import { CAPABILITY_TIER } from '../../../../src/domain/enterprise/capabilityTiers';

const allow = (capability: Capability): AuthDecision => ({ allow: true, capability });
const deps = (authorize: EnterpriseDeps['authorize']): EnterpriseDeps => ({
  kv: { get: async () => undefined, set: async () => undefined, delete: async () => undefined, list: async () => ({ keys: [], nextCursor: null }) },
  clock: { nowMs: () => 1 }, sealer: () => ({ seal: () => 'a'.repeat(64) }), license: { read: () => undefined },
  permissions: { administrator: () => 'GRANTED' }, actors: { derive: () => ({ kind: 'NONE', ref: null }) as never }, authorize,
});
const fakeResolver = () => { const defs: Record<string, (r: unknown) => Promise<unknown>> = {}; return { defs, define: (k: string, f: (r: unknown) => Promise<unknown>) => { defs[k] = f; } }; };
const mod = (over: Partial<EnterpriseResolverModule> = {}): EnterpriseResolverModule => ({
  name: 'demo',
  resolvers: { ft_demoPaid_v1: async () => ({ ok: true, who: 'paid' }), ft_demoFree_v1: async () => ({ ok: true, who: 'free' }) },
  classification: { ft_demoPaid_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_CAMPAIGNS' }, ft_demoFree_v1: { class: 'ADMIN', capability: 'COLLECT' } },
  ...over,
});

describe('the registry', () => {
  it('R67: ENTERPRISE_MODULES holds the runtime modules with no gap; an EMPTY list still defines nothing, never evaluates the deps provider and does not throw', () => {
    expect(ENTERPRISE_MODULES.map((m) => m.name)).toEqual(['storage', 'collection', 'campaigns', 'decisions', 'reporting', 'policy', 'inventory', 'extended-datasets', 'config-snapshots', 'write-restore-field', 'write-create-task', 'migration', 'changes-since-review', 'access-intelligence', 'licence-review', 'remediation', 'privacy', 'verification-policy', 'policy-upgrade', 'governance-views', 'auditor-access', 'roleadmin', 'audit-retention', 'evidence-retention', 'signing-keys', 'attestation', 'alerting', 'ops-journey', 'ops-bulk', 'ops-inbox', 'ops-restore-journey', 'ops-access-journey', 'ops-recert-journey', 'access-deepening', 'ops-backup-journey', 'ops-licence-review', 'ops-recert', 'policy-enforce', 'ops-deploy-journey', 'ops-deploy-import', 'report-settings']);
    expect(enterpriseGaps(ENTERPRISE_MODULES)).toEqual([]); expect(validateEnterpriseModules(ENTERPRISE_MODULES)).toEqual([]);
    const r = fakeResolver(); const provider = vi.fn();
    expect(registerEnterpriseModules(r, [], provider as never)).toEqual([]);
    expect(Object.keys(r.defs)).toEqual([]); expect(provider).not.toHaveBeenCalled();
  });
});

describe('validation: every key must be classified and consistent with the capability tier table', () => {
  it('a valid module has no problems and yields derived classification rows', () => {
    expect(validateEnterpriseModules([mod()])).toEqual([]);
    expect(enterpriseClassificationRows([mod()])).toEqual([
      { key: 'ft_demoFree_v1', classification: 'ADMIN', wrapper: 'adminOnly', capability: 'COLLECT', module: 'demo' },
      { key: 'ft_demoPaid_v1', classification: 'ADMIN_LICENSED', wrapper: 'licensedAdminOnly', capability: 'MANAGE_CAMPAIGNS', module: 'demo' },
    ]);
  });
  const bad: Array<[string, EnterpriseResolverModule[], string]> = [
    ['an unclassified key', [mod({ classification: { ft_demoPaid_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_CAMPAIGNS' } } })], 'KEY_UNCLASSIFIED:demo:ft_demoFree_v1'],
    ['a classification without a handler', [mod({ classification: { ...mod().classification, ft_ghost_v1: { class: 'ADMIN', capability: 'COLLECT' } } })], 'CLASSIFICATION_WITHOUT_HANDLER:demo:ft_ghost_v1'],
    ['the public class', [mod({ classification: { ...mod().classification, ft_demoFree_v1: { class: 'PUBLIC_NON_SENSITIVE', capability: 'COLLECT' } as never } })], 'CLASS_NOT_ALLOWED:demo:ft_demoFree_v1:PUBLIC_NON_SENSITIVE'],
    ['a licensed class on a free capability', [mod({ classification: { ...mod().classification, ft_demoFree_v1: { class: 'ADMIN_LICENSED', capability: 'COLLECT' } } })], 'LICENSED_CLASS_ON_FREE_CAPABILITY:demo:ft_demoFree_v1'],
    ['a paid capability without the licence gate', [mod({ classification: { ...mod().classification, ft_demoPaid_v1: { class: 'ADMIN', capability: 'MANAGE_CAMPAIGNS' } } })], 'PAID_CAPABILITY_WITHOUT_LICENCE_GATE:demo:ft_demoPaid_v1'],
    ['an unknown capability', [mod({ classification: { ...mod().classification, ft_demoFree_v1: { class: 'ADMIN', capability: 'DROP_TABLES' as never } } })], 'CAPABILITY_UNKNOWN:demo:ft_demoFree_v1'],
    ['a key that collides with a shipped key', [mod({ resolvers: { refreshNow: async () => 1 }, classification: { refreshNow: { class: 'ADMIN', capability: 'COLLECT' } } })], 'KEY_INVALID:demo:refreshNow'],
    ['a malformed key', [mod({ resolvers: { 'not a key': async () => 1 }, classification: { 'not a key': { class: 'ADMIN', capability: 'COLLECT' } } })], 'KEY_INVALID:demo:not a key'],
    ['a duplicate key across modules', [mod(), mod({ name: 'other' })], 'KEY_DUPLICATE:ft_demoFree_v1:demo:other'],
    ['a duplicate module name', [mod(), mod({ resolvers: {}, classification: {} })], 'MODULE_DUPLICATE:demo'],
    ['a non-function handler', [mod({ resolvers: { ft_demoFree_v1: 5 as never, ft_demoPaid_v1: async () => 1 } })], 'HANDLER_NOT_A_FUNCTION:demo:ft_demoFree_v1'],
  ];
  for (const [name, modules, expected] of bad) it(`refuses ${name}`, () => expect(validateEnterpriseModules(modules)).toContain(expected));
  it('a key equal to a shipped key is also refused as reserved when it has a valid shape', () => {
    expect(validateEnterpriseModules([mod({ resolvers: { ft_demoFree_v1: async () => 1 }, classification: { ft_demoFree_v1: { class: 'ADMIN', capability: 'COLLECT' } } })], new Set(['ft_demoFree_v1']))).toContain('KEY_RESERVED:demo:ft_demoFree_v1');
  });
  it('registration is atomic: when any module is invalid nothing is defined and the provider is not evaluated', () => {
    const r = fakeResolver(); const provider = vi.fn();
    expect(() => registerEnterpriseModules(r, [mod(), mod({ name: 'other', resolvers: { ft_x_v1: async () => 1 }, classification: {} })], provider as never)).toThrow(EnterpriseRegistrationError);
    expect(Object.keys(r.defs)).toEqual([]); expect(provider).not.toHaveBeenCalled();
  });
});

describe('registration defines every key behind the shared guard', () => {
  it('defines keys in sorted order; the handler runs only after an ALLOW for ITS capability, and receives the injected ports', async () => {
    const r = fakeResolver(); const calls: string[] = [];
    const authorize = vi.fn(async (c: Capability) => { calls.push(c); return allow(c); });
    const seen: unknown[] = [];
    const m = mod({ resolvers: { ft_demoPaid_v1: async (_req, call) => { seen.push(call); return { ok: true }; }, ft_demoFree_v1: async () => ({ ok: true }) } });
    const d = deps(authorize as never);
    expect(registerEnterpriseModules(r, [m], d)).toEqual(['ft_demoFree_v1', 'ft_demoPaid_v1']);
    expect(await r.defs.ft_demoPaid_v1({ x: 1 })).toEqual({ ok: true });
    expect(calls).toEqual(['MANAGE_CAMPAIGNS']);
    // Changed assertion: the resolver receives a live view of the deps whose store claims its storage units; every other member is the very same object, and the store reads through to the given one
    expect(seen[0]).toMatchObject({ key: 'ft_demoPaid_v1', capability: 'MANAGE_CAMPAIGNS' });
    for (const k of Object.keys(d as object).filter((x) => x !== 'kv')) expect((seen[0] as any).deps[k], `member ${k} is the given one`).toBe((d as any)[k]);
    expect(Object.keys((seen[0] as any).deps).sort()).toEqual(Object.keys(d as object).sort());
  });
  it('a denial is a value and the handler is never called; check-failed is retryable and is NOT reported as "not an administrator"', async () => {
    const r = fakeResolver(); const handler = vi.fn(async () => ({ ok: true }));
    const m = mod({ resolvers: { ft_demoPaid_v1: handler, ft_demoFree_v1: handler } });
    let reason: (typeof AUTH_DENIAL_REASONS)[number] = 'LICENSE_REQUIRED';
    registerEnterpriseModules(r, [m], deps(async (c) => ({ allow: false, capability: c, reason })));
    for (const x of AUTH_DENIAL_REASONS) {
      reason = x;
      const out = (await r.defs.ft_demoPaid_v1({})) as { ok: boolean; status: string; retryable: boolean; debugCode: string };
      expect(out.ok).toBe(false); expect(out.debugCode).toBe(x);
      expect(out.retryable).toBe(x === 'PERMISSION_CHECK_FAILED' || x === 'MALFORMED_PERMISSION_RESPONSE' || x === 'STALE_AUTHORITY');
    }
    reason = 'PERMISSION_CHECK_FAILED';
    expect(await r.defs.ft_demoPaid_v1({})).toMatchObject({ status: 'PERMISSION_CHECK_UNAVAILABLE', retryable: true });
    reason = 'NOT_ADMINISTRATOR';
    expect(await r.defs.ft_demoPaid_v1({})).toMatchObject({ status: 'FORBIDDEN', retryable: false });
    expect(handler).not.toHaveBeenCalled();
  });
  it('a throwing decision becomes PERMISSION_CHECK_FAILED (fails closed), a throwing handler becomes the safe error envelope; both are reported to onError, never swallowed', async () => {
    const r = fakeResolver(); const errors: Array<[string, string]> = [];
    let boom = true;
    const m = mod({ resolvers: { ft_demoPaid_v1: async () => { throw new Error('secret detail'); }, ft_demoFree_v1: async () => 1 } });
    registerEnterpriseModules(r, [m], deps(async (c) => { if (boom) throw new Error('probe down'); return allow(c); }), { onError: (n, stage) => { errors.push([n, stage]); } });
    expect(await r.defs.ft_demoPaid_v1({})).toMatchObject({ ok: false, status: 'PERMISSION_CHECK_UNAVAILABLE', debugCode: 'PERMISSION_CHECK_FAILED' });
    boom = false;
    const out = await r.defs.ft_demoPaid_v1({});
    expect(out).toEqual({ ok: false, status: 'ERROR', reason: 'Service temporarily unavailable. Please try again.', debugCode: 'ft_demoPaid_v1_ERR' });
    expect(JSON.stringify(out)).not.toContain('secret detail');
    expect(errors).toEqual([['ft_demoPaid_v1', 'AUTHORIZE'], ['ft_demoPaid_v1', 'HANDLER']]);
  });
  it('missing deps are refused before the first define', () => {
    const r = fakeResolver();
    expect(() => registerEnterpriseModules(r, [mod()], { ...deps(async (c) => allow(c)), kv: undefined as never })).toThrow('ENTERPRISE_DEPS_INVALID');
    expect(Object.keys(r.defs)).toEqual([]);
  });
});

describe('the guard factories', () => {
  const ok = { authorize: async (c: Capability) => allow(c) };
  it('licensedAdminOnly refuses to wrap a FREE capability and the free guard refuses a PAID one (definition time)', () => {
    expect(() => createLicensedAdminOnly(ok)('x', 'COLLECT', async () => 1)).toThrow('GUARD_TIER_MISMATCH:COLLECT:FREE');
    expect(() => createCapabilityGuard(ok)('x', 'APPROVE', async () => 1)).toThrow('GUARD_TIER_MISMATCH:APPROVE:PAID');
    expect(() => createLicensedAdminOnly(ok)('x', 'NOPE' as never, async () => 1)).toThrow('GUARD_CAPABILITY_UNKNOWN');
    expect(() => createLicensedAdminOnly({} as never)).toThrow('GUARD_DEPS_INVALID');
  });
  it('an allow that names another capability is not an allow for this one', async () => {
    const g = createLicensedAdminOnly({ authorize: async () => allow('APPROVE') })('k', 'MANAGE_CAMPAIGNS', async () => ({ ok: true }));
    expect(await g({})).toMatchObject({ ok: false, debugCode: 'ROLE_NOT_ASSIGNED' });
  });
  it('a malformed decision value is a denial, never an allow', async () => {
    for (const bad of [undefined, null, 5, {}, { allow: 'yes' }]) {
      const g = createLicensedAdminOnly({ authorize: async () => bad as never })('k', 'MANAGE_CAMPAIGNS', async () => ({ ok: true }));
      expect(await g({})).toMatchObject({ ok: false });
    }
  });
  it('an audit failure without an onError hook propagates (not swallowed); with a hook the call outcome is unchanged', async () => {
    const audit = async () => { throw new Error('sink down'); };
    await expect(createLicensedAdminOnly({ ...ok, audit })('k', 'MANAGE_CAMPAIGNS', async () => 1)({})).rejects.toThrow('sink down');
    const seen: string[] = [];
    expect(await createLicensedAdminOnly({ ...ok, audit, onError: (_n, s) => { seen.push(s); } })('k', 'MANAGE_CAMPAIGNS', async () => 7)({})).toBe(7);
    expect(seen).toEqual(['AUDIT']);
  });
  it('every shared denial reason has an envelope; an unknown reason maps to the conservative non-retryable one', () => {
    for (const r of AUTH_DENIAL_REASONS) expect(denialEnvelope(r).debugCode).toBe(r);
    expect(denialEnvelope('SOMETHING_ELSE' as never)).toMatchObject({ status: 'FORBIDDEN', retryable: false });
  });
  it('the shared admin-check table: only NOT_ADMIN is a verdict, a failed or malformed check is not a denial of the permission', () => {
    expect([...ADMIN_CHECKS]).toEqual(['VERIFIED_ADMIN', 'NOT_ADMIN', 'CHECK_FAILED', 'MALFORMED']);
    expect(ADMIN_CHECK_IS_VERDICT).toEqual({ VERIFIED_ADMIN: true, NOT_ADMIN: true, CHECK_FAILED: false, MALFORMED: false });
    expect(ADMIN_CHECK_DENIAL).toEqual({ VERIFIED_ADMIN: null, NOT_ADMIN: 'NOT_ADMINISTRATOR', CHECK_FAILED: 'PERMISSION_CHECK_FAILED', MALFORMED: 'MALFORMED_PERMISSION_RESPONSE' });
  });
  it('the tier table classifies every capability exactly once', () => {
    for (const c of Object.keys(CAPABILITY_TIER)) expect(['FREE', 'PAID']).toContain(CAPABILITY_TIER[c as Capability]);
  });
});

describe('Forge adapter assembly (R66 runtime F: sealer, actors and authorize are wired; the former not-wired tests are replaced)', () => {
  const rnd = { bytes: (n: number) => Uint8Array.from({ length: n }, (_, i) => i + 1) };
  const ports = (resp: unknown) => ({ kvs: {}, beginsWith: (p: string) => p, requestMyPermissionsAsUser: async () => resp as never, random: rnd });
  const ADMIN = { ok: true, json: async () => ({ permissions: { ADMINISTER: { havePermission: true } } }) };
  const REQ = { context: { accountId: 'SYN_admin_0001', cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444', license: { active: true } } };
  it('sealer, actors and authorize no longer throw ENTERPRISE_ADAPTER_NOT_WIRED: the sealer seals, actors are NONE while identity persistence is OFF', () => {
    const d = createForgeEnterpriseDeps(ports({}));
    expect(d.sealer().seal('m')).toMatch(/^[0-9a-f]{64}$/);
    expect(d.actors.derive('SYN_admin_0001')).toMatchObject({ kind: 'NONE' });
    expect(EnterpriseAdapterNotWiredError.name).toBe('EnterpriseAdapterNotWiredError');
  });
  it('the wired authorize behind the guard allows a verified licensed administrator and refuses an unlicensed one without running the handler', async () => {
    const d = createForgeEnterpriseDeps(ports(ADMIN));
    const handler = vi.fn(async () => ({ ok: true }));
    const g = createLicensedAdminOnly({ authorize: async (c, r) => d.authorize(c, r, { attribution: 'NONE', separation: null }) })('k', 'MANAGE_CAMPAIGNS', handler);
    expect(await g(REQ)).toEqual({ ok: true }); expect(handler).toHaveBeenCalledTimes(1);
    expect(await g({ context: { ...REQ.context, license: { active: false } } })).toMatchObject({ ok: false, debugCode: 'LICENSE_REQUIRED' }); expect(handler).toHaveBeenCalledTimes(1);
  });
  it('the permission probe is tri-state: GRANTED, DENIED, ERROR (429) and MALFORMED are distinct', async () => {
    const mk = (resp: unknown) => createForgeEnterpriseDeps(ports(resp)).permissions.forRequest!(REQ).administrator();
    expect(await mk({ ok: true, json: async () => ({ permissions: { ADMINISTER: { havePermission: true } } }) })).toBe('GRANTED');
    expect(await mk({ ok: true, json: async () => ({ permissions: { ADMINISTER: { havePermission: false } } }) })).toBe('DENIED');
    expect(await mk({ ok: false, status: 429, json: async () => ({}) })).toBe('ERROR');
    expect(await mk({ ok: true, json: async () => ({ nope: 1 }) })).toBe('MALFORMED');
  });
  it('the licence reader returns only request.context.license; payload and top-level fields are never read', () => {
    const d = createForgeEnterpriseDeps(ports({}));
    expect(d.license.read({ context: { license: { active: true } }, license: { active: false }, call: { payload: { license: 1 } } })).toEqual({ active: true });
    expect(d.license.read({ license: { active: true } })).toBeUndefined(); expect(d.license.read(null)).toBeUndefined();
  });
  it('invalid forge ports are refused (including a missing random source)', () => {
    expect(() => createForgeEnterpriseDeps({} as never)).toThrow('FORGE_PORTS_INVALID');
    expect(() => createForgeEnterpriseDeps({ kvs: {}, beginsWith: () => 1, requestMyPermissionsAsUser: async () => ({}) as never } as never)).toThrow('FORGE_PORTS_INVALID');
  });
});
