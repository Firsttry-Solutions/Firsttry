/**
 * Runtime builder F / the four runtime authorisation adapters (sealer, permission probe, actors, licence runtime). Written BEFORE the adapters (tests-first).
 * Hostile paths: broken randomness, secret provider fault, 429/5xx/timeouts/malformed/thrown probe, no user context, flag handling, malformed licences.
 */
import { describe, it, expect, vi } from 'vitest';
import { createEphemeralSealingKeyProvider, createForgeSecretSealingKeyProvider, selectSealingKeyProvider, createInvocationSealer, SEALING_KEY_BYTES } from '../../../../src/infra/enterprise/sealer';
import { createAdminPermissionProbe, createRequestScopedProbe, onceProbe } from '../../../../src/infra/enterprise/permissionProbe';
import { createActorService, identityFlagsFromEnv, IDENTITY_FLAGS_OFF, IDENTITY_PERSISTENCE_FLAG_NAME } from '../../../../src/infra/enterprise/actors';
import { requestContextLicenseSource, injectedLicenseSource, snapshotToRawLicense, assessRequestLicense, runtimeScheduledGate, DEFAULT_LICENSING_CONFIG } from '../../../../src/infra/enterprise/licenseRuntime';
import { derivePseudonym, NO_ACTOR, ACTOR_REF_PATTERN } from '../../../../src/domain/enterprise/actorRef';
import { issueAuthContext, verifyAuthContext } from '../../../../src/domain/enterprise/decisions/authz';
import { counterRandom, scriptedTransport, manualTimers, request, LICENSE, T0, type LicenseName } from '../../../support/enterprise/runtime.mts';
import { syntheticInstallSecret } from '../../../support/enterprise/syntheticActors.mts';

describe('sealer: per-invocation ephemeral key, Forge-secret adapter NOT enabled without the identity approval', () => {
  it('two sealers of one process seal the same message differently (fresh key per invocation) and each is deterministic', () => {
    const r = counterRandom();
    const p = createEphemeralSealingKeyProvider(r);
    const a = createInvocationSealer(p); const b = createInvocationSealer(p);
    const m = 'message';
    expect(a.seal(m)).toMatch(/^[0-9a-f]{64}$/); expect(a.seal(m)).toBe(a.seal(m)); expect(a.seal(m)).not.toBe(b.seal(m));
    expect(r.calls()).toBe(2);                       // the key is generated at invocation start (sealer creation), not per seal
  });
  it('the key is never exposed: no property, no JSON, no string form carries it', () => {
    const r = counterRandom('canary-seed');
    const key = Buffer.from(r.bytes(SEALING_KEY_BYTES)).toString('hex');
    const s = createInvocationSealer(createEphemeralSealingKeyProvider(counterRandom('canary-seed')));
    expect(Object.keys(s)).toEqual(['seal']);
    expect(JSON.stringify(s)).toBe('{}');
    expect(String(s.seal.toString())).not.toContain(key);
    expect(Object.isFrozen(s)).toBe(true);
  });
  it('a broken randomness port fails closed with a fixed code: wrong length, all zeros, not bytes, throwing', () => {
    for (const bad of [{ bytes: () => new Uint8Array(8) }, { bytes: () => new Uint8Array(SEALING_KEY_BYTES) }, { bytes: () => 'abc' as never }, { bytes: () => { throw new Error('rng down'); } }]) {
      expect(() => createInvocationSealer(createEphemeralSealingKeyProvider(bad as never))).toThrow();
    }
    expect(() => createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: () => new Uint8Array(8) }))).toThrow('SEALING_KEY_INVALID');
    expect(() => createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: () => new Uint8Array(SEALING_KEY_BYTES) }))).toThrow('SEALING_KEY_INVALID');
  });
  it('a sealed AuthContext verifies in its own invocation and NOT under another invocation key (context cannot outlive its invocation)', () => {
    const p = createEphemeralSealingKeyProvider(counterRandom());
    const s1 = createInvocationSealer(p); const s2 = createInvocationSealer(p);
    const actor = derivePseudonym('SYN_admin_0001', { hmacSha256Hex: () => 'a'.repeat(64) });
    const issued = issueAuthContext({ tenantId: 'aaaaaaaa-1111-2222-3333-444444444444', invocationId: 'inv-0001-aaaa', actor, adminCheck: 'VERIFIED_ADMIN', roles: [], capabilities: ['COLLECT'], issuedAtMs: T0 }, s1);
    expect(issued.ok).toBe(true);
    const v = (sealer: typeof s1) => ({ sealer, tenantId: 'aaaaaaaa-1111-2222-3333-444444444444', invocationId: 'inv-0001-aaaa' });
    expect(verifyAuthContext(issued.context, v(s1), T0 + 1).valid).toBe(true);
    expect(verifyAuthContext(issued.context, v(s2), T0 + 1)).toMatchObject({ valid: false, reason: 'ROLE_NOT_ASSIGNED' });
  });
  it('the Forge-secret provider is a thin adapter: reads 64 hex from the injected source, fixed error code when missing or malformed, never echoes the value', () => {
    const hex = 'ab'.repeat(32);
    expect(Buffer.from(createForgeSecretSealingKeyProvider({ read: () => hex }).keyForInvocation()).toString('hex')).toBe(hex);
    for (const bad of [undefined, '', 'zz'.repeat(32), 'ab'.repeat(31), 'SECRET-CANARY-VALUE']) {
      let message = '';
      try { createForgeSecretSealingKeyProvider({ read: () => bad }).keyForInvocation(); } catch (e) { message = (e as Error).message; }
      expect(message).toBe('SEALING_SECRET_UNAVAILABLE');
    }
  });
  it('selection: the secret provider is used ONLY when identity persistence is approved; otherwise it is never even called', () => {
    const eph = createEphemeralSealingKeyProvider(counterRandom());
    const read = vi.fn(() => 'ab'.repeat(32));
    const secret = createForgeSecretSealingKeyProvider({ read });
    expect(selectSealingKeyProvider({ identityPersistenceApproved: false, ephemeral: eph, secret })).toBe(eph);
    expect(selectSealingKeyProvider({ identityPersistenceApproved: true, ephemeral: eph, secret: null })).toBe(eph);
    expect(selectSealingKeyProvider({ identityPersistenceApproved: true, ephemeral: eph, secret })).toBe(secret);
    createInvocationSealer(selectSealingKeyProvider({ identityPersistenceApproved: false, ephemeral: eph, secret }));
    expect(read).not.toHaveBeenCalled();
  });
});

describe('permission probe: GRANTED | DENIED | ERROR | MALFORMED, nothing cached, only with an invoking user', () => {
  const run = async (script: Parameters<typeof scriptedTransport>[0], opts = {}) => { const t = scriptedTransport(script); return { out: await createAdminPermissionProbe(() => t.run(), opts).administrator(), t }; };
  it('maps the documented answers', async () => {
    expect((await run('ADMIN')).out).toBe('GRANTED');
    expect((await run('NOT_ADMIN')).out).toBe('DENIED');
    expect((await run('MALFORMED_BODY')).out).toBe('MALFORMED');
    expect((await run('BAD_JSON')).out).toBe('MALFORMED');
  });
  it('429, 5xx and a thrown transport error are ERROR, never DENIED (finding F06G)', async () => {
    for (const s of ['HTTP_429', 'HTTP_500', 'HTTP_503', 'THROWS'] as const) expect((await run(s)).out, s).toBe('ERROR');
  });
  it('a transport that throws synchronously is ERROR', async () => {
    expect(await createAdminPermissionProbe((() => { throw new Error('sync boom'); }) as never).administrator()).toBe('ERROR');
  });
  it('a hanging request is ERROR once the injected timeout fires; a prompt answer cancels the timer', async () => {
    const timers = manualTimers();
    const hang = scriptedTransport('HANG');
    const p = createAdminPermissionProbe(() => hang.run(), { timeoutMs: 5_000, timers }).administrator();
    await Promise.resolve(); expect(timers.live()).toBe(1);
    timers.fire();
    expect(await p).toBe('ERROR');
    const ok = scriptedTransport('ADMIN'); const t2 = manualTimers();
    expect(await createAdminPermissionProbe(() => ok.run(), { timeoutMs: 5_000, timers: t2 }).administrator()).toBe('GRANTED');
    expect(t2.live()).toBe(0);
  });
  it('invalid timeout configuration is refused', () => {
    for (const ms of [0, -1, 1.5, 120_000, Number.NaN]) expect(() => createAdminPermissionProbe(() => scriptedTransport('ADMIN').run(), { timeoutMs: ms, timers: manualTimers() })).toThrow('PROBE_TIMEOUT_INVALID');
  });
  it('NOTHING is cached: every administrator() call is a fresh request (a revocation between two calls is visible)', async () => {
    const t = scriptedTransport('ADMIN'); const probe = createAdminPermissionProbe(() => t.run());
    expect(await probe.administrator()).toBe('GRANTED'); t.script = 'NOT_ADMIN'; expect(await probe.administrator()).toBe('DENIED'); expect(t.calls()).toBe(2);
  });
  it('the request-scoped probe never calls the transport without a verified invoking user (a scheduled or queue context has no accountId)', async () => {
    for (const r of [request({ accountId: null }), request({ accountId: '' }), request({ accountId: 'unknown' }), {}, null, undefined, { context: null }, request({ accountId: 'bad id!' })]) {
      const t = scriptedTransport('ADMIN');
      expect(await createRequestScopedProbe(r, () => t.run()).administrator(), JSON.stringify(r)).toBe('ERROR');
      expect(t.calls()).toBe(0);
    }
    const t = scriptedTransport('ADMIN');
    expect(await createRequestScopedProbe(request({ accountId: 'SYN_admin_0001' }), () => t.run()).administrator()).toBe('GRANTED'); expect(t.calls()).toBe(1);
  });
  it('the payload and top-level fields never supply the user: only request.context.accountId counts', async () => {
    const t = scriptedTransport('ADMIN');
    const r = { call: { payload: { accountId: 'SYN_admin_0001' } }, accountId: 'SYN_admin_0001', payload: { accountId: 'SYN_admin_0001' }, context: {} };
    expect(await createRequestScopedProbe(r, () => t.run()).administrator()).toBe('ERROR'); expect(t.calls()).toBe(0);
  });
  it('onceProbe asks at most once within ONE decision and exposes the single outcome; a new instance asks again (no cross-request memory)', async () => {
    const t = scriptedTransport('ADMIN');
    const a = onceProbe(createAdminPermissionProbe(() => t.run()));
    expect(a.outcome()).toBeNull();
    expect(await Promise.all([a.administrator(), a.administrator()])).toEqual(['GRANTED', 'GRANTED']); expect(t.calls()).toBe(1); expect(await a.outcome()).toBe('GRANTED');
    const b = onceProbe(createAdminPermissionProbe(() => t.run())); await b.administrator(); expect(t.calls()).toBe(2);
  });
});

describe('actors: ActorRef only through an injected ActorHmac, behind ENTERPRISE_IDENTITY_PERSISTENCE (default OFF)', () => {
  const eph = { hmacSha256Hex: (m: string) => (m.length % 2 === 0 ? 'a' : 'b').repeat(64) };
  it('the flag defaults OFF and only the exact value ON enables it', () => {
    expect(IDENTITY_PERSISTENCE_FLAG_NAME).toBe('ENTERPRISE_IDENTITY_PERSISTENCE');
    expect(IDENTITY_FLAGS_OFF.identityPersistenceEnabled()).toBe(false);
    for (const v of [undefined, '', 'on', 'true', '1', 'ON ', 'yes', 'OFF']) expect(identityFlagsFromEnv({ ENTERPRISE_IDENTITY_PERSISTENCE: v }).identityPersistenceEnabled(), String(v)).toBe(false);
    expect(identityFlagsFromEnv({}).identityPersistenceEnabled()).toBe(false);
    expect(identityFlagsFromEnv({ ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }).identityPersistenceEnabled()).toBe(true);
  });
  it('OFF: the stored actor is NONE for every account, the authorisation actor is an ephemeral pseudonym, nothing is persistable', () => {
    const svc = createActorService({ flags: IDENTITY_FLAGS_OFF, installSecret: syntheticInstallSecret('s') });   // even with a provider present
    expect(svc.derive('SYN_admin_0001')).toBe(NO_ACTOR);
    const r = svc.resolve('SYN_admin_0001', eph);
    expect(r).toMatchObject({ state: 'IDENTITY_PERSISTENCE_NOT_APPROVED', persistable: false });
    expect(r.storedActor).toBe(NO_ACTOR); expect(r.authActor.kind).toBe('PSEUDONYM'); expect(r.authActor.ref).toMatch(ACTOR_REF_PATTERN);
  });
  it('the install secret provider is not even consulted while the flag is OFF', () => {
    const actorHmac = vi.fn(() => eph);
    const svc = createActorService({ flags: IDENTITY_FLAGS_OFF, installSecret: { actorHmac } });
    svc.resolve('SYN_admin_0001', eph); svc.derive('SYN_admin_0001');
    expect(actorHmac).not.toHaveBeenCalled();
  });
  it('ON without a provider (the real provider is BLOCKED(identity approval)) is SECRET_UNAVAILABLE: not persistable, never regenerated', () => {
    const svc = createActorService({ flags: identityFlagsFromEnv({ ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }), installSecret: null });
    expect(svc.derive('SYN_admin_0001')).toBe(NO_ACTOR);
    expect(svc.resolve('SYN_admin_0001', eph)).toMatchObject({ state: 'SECRET_UNAVAILABLE', persistable: false });
  });
  it('ON with a (synthetic) provider: stable pseudonym per account and secret, different per secret, persistable', () => {
    const on = identityFlagsFromEnv({ ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' });
    const a = createActorService({ flags: on, installSecret: syntheticInstallSecret('secret-A') }); const b = createActorService({ flags: on, installSecret: syntheticInstallSecret('secret-B') });
    const x = a.resolve('SYN_admin_0001', eph);
    expect(x).toMatchObject({ state: 'PERSISTABLE', persistable: true });
    expect(x.storedActor).toEqual(x.authActor);
    expect(a.derive('SYN_admin_0001')).toEqual(x.storedActor);
    expect(a.derive('SYN_admin_0001')).toEqual(a.derive('SYN_admin_0001'));
    expect(a.derive('SYN_admin_0001')).not.toEqual(a.derive('SYN_admin_0002'));
    expect(a.derive('SYN_admin_0001')).not.toEqual(b.derive('SYN_admin_0001'));
  });
  it('a provider that throws or returns malformed output is SECRET_UNAVAILABLE with a fixed state, and no account string appears in it', () => {
    const on = identityFlagsFromEnv({ ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' });
    for (const bad of [{ actorHmac: () => { throw new Error('vault down SYN_admin_0001'); } }, { actorHmac: () => ({ hmacSha256Hex: () => 'xyz' }) }]) {
      const r = createActorService({ flags: on, installSecret: bad as never }).resolve('SYN_admin_0001', eph);
      expect(r.state).toBe('SECRET_UNAVAILABLE'); expect(r.persistable).toBe(false); expect(JSON.stringify(r)).not.toContain('SYN_admin_0001');
    }
  });
  it('no verified identity (absent, empty, unknown, malformed, non-string) is NO_VERIFIED_IDENTITY with the NONE actor', () => {
    const svc = createActorService({ flags: identityFlagsFromEnv({ ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }), installSecret: syntheticInstallSecret('s') });
    for (const bad of [undefined, null, '', 'unknown', 'a b', 5, {}, 'x'.repeat(200)]) {
      const r = svc.resolve(bad, eph);
      expect(r, String(bad)).toMatchObject({ state: 'NO_VERIFIED_IDENTITY', persistable: false }); expect(r.authActor).toBe(NO_ACTOR); expect(r.storedActor).toBe(NO_ACTOR);
    }
  });
});

describe('licence runtime: request.context.license ONLY, through the shared entitlement mapper, five states plus malformed', () => {
  const NOW = T0;
  const stateOf = (name: LicenseName) => assessRequestLicense(requestContextLicenseSource, request({ license: LICENSE[name] }), NOW, 'FRESH');
  it('classifies the five states and the malformed shape (fail closed)', () => {
    expect(stateOf('active')).toMatchObject({ state: 'LICENSED', reason: 'ACTIVE_PAID', paidAllowed: true });
    expect(stateOf('trial')).toMatchObject({ state: 'TRIAL', reason: 'ACTIVE_EVALUATION', paidAllowed: true });
    expect(stateOf('inactive')).toMatchObject({ state: 'UNLICENSED', reason: 'INACTIVE', paidAllowed: false });
    expect(stateOf('expired')).toMatchObject({ state: 'UNLICENSED', reason: 'EXPIRED', paidAllowed: false });
    expect(stateOf('undefined')).toMatchObject({ state: 'UNLICENSED', reason: 'LICENSE_UNDEFINED', paidAllowed: false });
    expect(stateOf('malformed')).toMatchObject({ state: 'UNKNOWN', reason: 'MALFORMED_LICENSE', paidAllowed: false });
  });
  it('payload, top-level and call.payload licence fields are never read', () => {
    const r = { context: {}, license: { active: true }, payload: { license: { active: true } }, call: { payload: { license: { active: true } } } };
    expect(requestContextLicenseSource.read(r)).toBeUndefined();
    expect(assessRequestLicense(requestContextLicenseSource, r, NOW, 'FRESH').paidAllowed).toBe(false);
    for (const bad of [null, undefined, 5, 'x', { context: null }, { context: 'x' }]) expect(requestContextLicenseSource.read(bad as never)).toBeUndefined();
  });
  it('every hostile licence value is UNKNOWN and never paid: arrays, strings, symbols, __proto__, extra fields, non-boolean active, bad dates', () => {
    for (const raw of [[], 'active', 7, null, { active: 1 }, { active: true, trialEndDate: 'tomorrow' }, JSON.parse('{"__proto__":{"active":true}}'), { [Symbol('x')]: 1 }, Object.create({ active: true })]) {
      const a = assessRequestLicense({ read: () => raw }, request(), NOW, 'FRESH');
      expect(a.paidAllowed, JSON.stringify(raw)).toBe(false);
    }
  });
  it('an injected LicenseSnapshot (tests) maps back to the same states; the injected source is not what production wires', () => {
    expect(snapshotToRawLicense({ present: false, active: null, isEvaluation: null, trialEndDate: null, subscriptionEndDate: null })).toBeUndefined();
    const s = (active: boolean | null, isEvaluation: boolean | null) => ({ present: true, active, isEvaluation, trialEndDate: null, subscriptionEndDate: null });
    expect(assessRequestLicense(injectedLicenseSource(s(true, false)), request(), NOW, 'FRESH').state).toBe('LICENSED');
    expect(assessRequestLicense(injectedLicenseSource(s(true, true)), request(), NOW, 'FRESH').state).toBe('TRIAL');
    expect(assessRequestLicense(injectedLicenseSource(s(false, false)), request(), NOW, 'FRESH').state).toBe('UNLICENSED');
    expect(assessRequestLicense(injectedLicenseSource(s(null, null)), request(), NOW, 'FRESH').state).toBe('UNKNOWN');
  });
  it('the scheduled gate has NO administrator input: unlicensed or absent => run false, zero Jira calls; licensed/trial => run', () => {
    const gate = (name: LicenseName) => runtimeScheduledGate({ license: LICENSE[name] }, NOW, null, DEFAULT_LICENSING_CONFIG, 'FRESH');
    expect(gate('active')).toMatchObject({ run: true, ledger: null, jiraCallsAllowed: null });
    expect(gate('trial').run).toBe(true);
    for (const n of ['inactive', 'expired', 'undefined', 'malformed'] as const) expect(gate(n), n).toMatchObject({ run: false, ledger: 'SKIPPED_UNLICENSED', jiraCallsAllowed: 0 });
    expect(runtimeScheduledGate(undefined, NOW, null, DEFAULT_LICENSING_CONFIG, 'FRESH').run).toBe(false);
    expect(runtimeScheduledGate(null, NOW, null, DEFAULT_LICENSING_CONFIG, 'FRESH').run).toBe(false);
  });
  it('grace is as configured: default none; a recorded lapse inside the configured window keeps paid access (GRACE), outside it does not', () => {
    const lapsedAt = NOW - 2 * 86_400_000;
    const obs = { lastState: 'UNLICENSED', lastObservedAtMs: NOW - 1000, firstObservedAtMs: NOW - 90 * 86_400_000, lapsedSinceMs: lapsedAt };
    expect(runtimeScheduledGate({ license: LICENSE.expired }, NOW, obs, DEFAULT_LICENSING_CONFIG, 'FRESH').run).toBe(false);
    expect(runtimeScheduledGate({ license: LICENSE.expired }, NOW, obs, { lapseGraceMs: 3 * 86_400_000, transitionNoticeMs: 0 }, 'FRESH')).toMatchObject({ run: true, paid: 'GRACE' });
    expect(runtimeScheduledGate({ license: LICENSE.expired }, NOW, obs, { lapseGraceMs: 1 * 86_400_000, transitionNoticeMs: 0 }, 'FRESH').run).toBe(false);
    expect(runtimeScheduledGate({ license: LICENSE.undefined }, NOW, obs, { lapseGraceMs: 3 * 86_400_000, transitionNoticeMs: 0 }, 'FRESH').run).toBe(false);   // never licensed: no grace
  });
});
