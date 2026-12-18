/** Lane 3B: sealed, server-issued authority (provenance, tenant, actor, capability, lifetime, invocation) and segregation of duties as pure functions. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { issueAuthContext, authorize, verifyAuthContext, evaluateSeparation, DEFAULT_AUTH_LIFETIME_MS, type AuthVerifier } from '../../../../src/domain/enterprise/decisions/authz';
import { derivePseudonym, NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';
import { testHmac } from '../../../__mocks__/enterprise-fixtures';
import { SEALER, sealerFor, TENANT, INVOCATION, VERIFIER, ctx, issueFor, T0 } from '../../../__mocks__/decisions-fixtures';

const A = derivePseudonym('acct-alpha', testHmac()), B = derivePseudonym('acct-beta', testHmac()), C = derivePseudonym('acct-gamma', testHmac());
const NOW = T0;
const az = (c: unknown, cap: any, v: AuthVerifier = VERIFIER, now = NOW) => authorize(c, cap, v, now);
const deny = (reason: string, capability: any) => ({ allow: false, capability, reason });

describe('issuing: only verified server-side inputs mint a context', () => {
  it('VERIFIED_ADMIN mints a sealed, frozen context bound to tenant, actor, roles, capabilities, invocation and a short lifetime', () => {
    const r = issueFor(A, ['REVIEWER']);
    expect(r.ok).toBe(true);
    const c = r.context!;
    expect(c).toMatchObject({ tenantId: TENANT, invocationId: INVOCATION, actor: A, roles: ['REVIEWER'], capabilities: ['REVIEW'], issuedAtMs: NOW, expiresAtMs: NOW + DEFAULT_AUTH_LIFETIME_MS });
    expect(c.seal).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.isFrozen(c)).toBe(true);
    expect(DEFAULT_AUTH_LIFETIME_MS).toBe(60_000);
  });
  it.each([['NOT_ADMIN', 'NOT_ADMINISTRATOR'], ['CHECK_FAILED', 'PERMISSION_CHECK_FAILED'], ['MALFORMED', 'MALFORMED_PERMISSION_RESPONSE'], ['MAYBE', 'MALFORMED_PERMISSION_RESPONSE'], [undefined, 'MALFORMED_PERMISSION_RESPONSE'], [true, 'MALFORMED_PERMISSION_RESPONSE']])('administrator check %s never yields a context for an administrator-only capability set (%s)', (adminCheck, reason) => {
    expect(issueFor(A, ['REVIEWER', 'APPROVER', 'AUDITOR'], { adminCheck, capabilities: ['CONFIGURE'] })).toEqual({ ok: false, reason });
    expect(issueFor(A, ['REVIEWER', 'APPROVER', 'AUDITOR'], { adminCheck, capabilities: ['REVIEW', 'MANAGE_CAMPAIGNS'] })).toEqual({ ok: false, reason });   // one admin-only capability in the set needs the administrator
  });
  it('DELEGATION: a non-administrator gets a context only for capabilities backed by the role slots he holds; the administrator check is not needed (and not trusted for anything else)', () => {
    for (const adminCheck of ['NOT_ADMIN', 'CHECK_FAILED']) {
      const r = issueFor(A, ['REVIEWER'], { adminCheck });
      expect(r.ok).toBe(true);
      expect(r.context).toMatchObject({ roles: ['REVIEWER'], capabilities: ['REVIEW'] });
      expect(az(r.context, 'REVIEW').allow).toBe(true);
      expect(az(r.context, 'APPROVE')).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });   // only his own capability
    }
    expect(issueFor(A, ['REVIEWER'], { adminCheck: 'NOT_ADMIN', capabilities: ['REVIEW', 'APPROVE'] })).toEqual({ ok: false, reason: 'NOT_ADMINISTRATOR' });   // a capability whose slot he does not hold
    expect(issueFor(A, [], { adminCheck: 'NOT_ADMIN', capabilities: ['REVIEW'] })).toEqual({ ok: false, reason: 'NOT_ADMINISTRATOR' });                        // no slot at all
    expect(issueFor(A, ['REVIEWER'], { adminCheck: 'NOT_ADMIN', capabilities: [] })).toEqual({ ok: false, reason: 'NOT_ADMINISTRATOR' });                        // an empty set is not a delegation
  });
  it('an unattributed actor mints nothing', () => {
    expect(issueFor(NO_ACTOR, ['REVIEWER'])).toEqual({ ok: false, reason: 'NO_IDENTITY' });
  });
  it('malformed inputs are programming errors with fixed codes', () => {
    expect(() => issueFor(A, ['ADMIN'])).toThrow('AUTH_ROLE_INVALID');
    expect(() => issueAuthContext({ tenantId: TENANT, invocationId: INVOCATION, actor: A, adminCheck: 'VERIFIED_ADMIN', roles: 'REVIEWER' as any, capabilities: [], issuedAtMs: NOW }, SEALER)).toThrow('AUTH_ROLE_INVALID');
    expect(() => issueFor({ kind: 'PSEUDONYM', ref: '5b10ac8d82e05b22cc7d4ef5' }, ['REVIEWER'])).toThrow('AUTH_ACTOR_INVALID');
    expect(() => issueFor(A, ['REVIEWER'], { capabilities: ['DO_ANYTHING'] })).toThrow('AUTH_CAPABILITY_INVALID');
    expect(() => issueFor(A, ['REVIEWER'], { tenantId: 'bad tenant!' })).toThrow('AUTH_TENANT_INVALID');
    expect(() => issueFor(A, ['REVIEWER'], { invocationId: 'x' })).toThrow('AUTH_INVOCATION_INVALID');
    expect(() => issueFor(A, ['REVIEWER'], { issuedAtMs: Number.NaN })).toThrow('AUTH_TIME_INVALID');
    expect(() => issueFor(A, ['REVIEWER'], { lifetimeMs: 61_000 })).toThrow('AUTH_LIFETIME_INVALID');
    expect(() => issueFor(A, ['REVIEWER'], { lifetimeMs: 0 })).toThrow('AUTH_LIFETIME_INVALID');
    expect(() => issueAuthContext({} as any, SEALER)).toThrow('AUTH_TENANT_INVALID');
    expect(() => issueFor(A, ['REVIEWER'], {}, null as any)).toThrow('AUTH_SEALER_MISSING');
    expect(() => issueFor(A, ['REVIEWER'], {}, { seal: () => 'short' })).toThrow('AUTH_SEAL_INVALID');
  });
  it('the injected maximum lifetime is honoured', () => {
    expect(issueAuthContext({ tenantId: TENANT, invocationId: INVOCATION, actor: A, adminCheck: 'VERIFIED_ADMIN', roles: ['REVIEWER'], capabilities: ['REVIEW'], issuedAtMs: NOW, lifetimeMs: 5_000 }, SEALER, 5_000).context!.expiresAtMs).toBe(NOW + 5_000);
    expect(() => issueAuthContext({ tenantId: TENANT, invocationId: INVOCATION, actor: A, adminCheck: 'VERIFIED_ADMIN', roles: ['REVIEWER'], capabilities: ['REVIEW'], issuedAtMs: NOW, lifetimeMs: 6_000 }, SEALER, 5_000)).toThrow('AUTH_LIFETIME_INVALID');
  });
});

describe('authorize: capability and role', () => {
  it('allows only a capability that is both sealed into the context and backed by its role slot', () => {
    const c = ctx(A, ['REVIEWER']);
    expect(az(c, 'REVIEW')).toEqual({ allow: true, capability: 'REVIEW' });
    expect(az(c, 'APPROVE')).toEqual(deny('ROLE_NOT_ASSIGNED', 'APPROVE'));
    expect(az(c, 'MANAGE_EXCEPTIONS')).toMatchObject({ allow: false });
  });
  it('a sealed capability without its role slot is still denied, and a role slot without the sealed capability is denied', () => {
    expect(az(issueFor(A, ['REVIEWER'], { capabilities: ['APPROVE'] }).context, 'APPROVE')).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });
    expect(az(issueFor(A, ['REVIEWER', 'APPROVER'], { capabilities: ['REVIEW'] }).context, 'APPROVE')).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });
  });
  it('an unknown capability is UNKNOWN_CAPABILITY; capabilities this lane does not own are denied', () => {
    expect(az(ctx(A), 'LAUNCH_ROCKET')).toEqual({ allow: false, capability: null, reason: 'UNKNOWN_CAPABILITY' });
    expect(az(issueFor(A, ['REVIEWER', 'APPROVER'], { capabilities: ['DELETE_EVIDENCE'] }).context, 'DELETE_EVIDENCE')).toMatchObject({ allow: false });
  });
  it('viewing history needs the sealed capability and the AUDITOR slot (the one shared table)', () => {
    expect(az(ctx(A, ['AUDITOR']), 'VIEW_AUDIT_HISTORY').allow).toBe(true);
    expect(az(ctx(A, ['APPROVER']), 'VIEW_AUDIT_HISTORY')).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });
    expect(az(issueFor(A, [], { capabilities: ['VIEW_AUDIT_HISTORY'] }).context, 'VIEW_AUDIT_HISTORY').allow).toBe(false);
    expect(az(issueFor(A, ['APPROVER'], { capabilities: ['APPROVE'] }).context, 'VIEW_AUDIT_HISTORY').allow).toBe(false);
  });
});

describe('forgery and copies', () => {
  it('hand-built objects, wrong-secret seals, plain values and lookalikes are never accepted', () => {
    const real = ctx(A, ['REVIEWER']);
    const handBuilt = { ...real, seal: sealerFor('some-other-secret').seal('x') };
    const wrongSecret = issueFor(A, ['REVIEWER', 'APPROVER'], {}, sealerFor('attacker-secret')).context;
    for (const c of [{ actor: A, roles: ['APPROVER', 'REVIEWER'] }, handBuilt, wrongSecret, null, undefined, 'APPROVER', 7, {}, []]) expect(az(c, 'APPROVE')).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });
  });
  it('a copy with a changed actor, roles, capabilities, tenant, invocation or expiry fails (seal covers every field)', () => {
    const real = ctx(A, ['REVIEWER']);
    const bad = (over: Record<string, unknown>) => az({ ...real, ...over }, 'REVIEW');
    expect(bad({ actor: B })).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });                       // cross-actor
    expect(bad({ roles: ['APPROVER', 'REVIEWER'] })).toMatchObject({ allow: false });                              // role escalation
    expect(az({ ...real, roles: ['APPROVER', 'REVIEWER'] }, 'APPROVE')).toMatchObject({ allow: false });
    expect(az({ ...real, capabilities: [...real.capabilities, 'APPROVE'] }, 'APPROVE')).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' }); // capability escalation
    expect(bad({ tenantId: 'tenant-other' })).toMatchObject({ allow: false });
    expect(bad({ invocationId: 'invocation-other' })).toMatchObject({ allow: false });
    expect(bad({ expiresAtMs: real.expiresAtMs + 3_600_000 })).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' }); // tampered expiry
    expect(bad({ issuedAtMs: real.issuedAtMs - 1 })).toMatchObject({ allow: false });
    expect(bad({ seal: 'f'.repeat(64) })).toMatchObject({ allow: false });
    expect(bad({ seal: undefined })).toMatchObject({ allow: false });
    expect(az({ ...real }, 'REVIEW').allow).toBe(true);   // an exact copy of a genuine context is the same authority, not an escalation
  });
  it('the issued context cannot be mutated', () => {
    const c = ctx(A, ['REVIEWER']);
    expect(() => { (c.roles as string[]).push('APPROVER'); }).toThrow();
    expect(() => { (c.capabilities as string[]).push('APPROVE'); }).toThrow();
    expect(() => { (c as any).actor = B; }).toThrow();
  });
  it('a copy of the roles/capabilities arrays passed to issue cannot be altered afterwards', () => {
    const roles = ['REVIEWER']; const caps = ['REVIEW'];
    const c = issueFor(A, roles, { capabilities: caps }).context!;
    roles.push('APPROVER'); caps.push('APPROVE');
    expect(az(c, 'APPROVE').allow).toBe(false);
  });
});

describe('tenant, invocation and lifetime binding', () => {
  it('a context minted for another tenant is refused TENANT_MISMATCH even under the same secret', () => {
    const other = issueFor(A, ['REVIEWER'], { tenantId: 'tenant-other-0002' }).context;
    expect(az(other, 'REVIEW')).toEqual(deny('TENANT_MISMATCH', 'REVIEW'));
  });
  it('two tenants with separate sealers cannot use each other\'s contexts', () => {
    const t1 = sealerFor('tenant-one-secret'), t2 = sealerFor('tenant-two-secret');
    const c1 = issueFor(A, ['REVIEWER'], {}, t1).context;
    expect(az(c1, 'REVIEW', { ...VERIFIER, sealer: t1 }).allow).toBe(true);
    expect(az(c1, 'REVIEW', { ...VERIFIER, sealer: t2 })).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });
  });
  it('stale authority is refused even with a valid seal: expiry instant, long after, and clock regression', () => {
    const c = ctx(A, ['REVIEWER']);
    expect(az(c, 'REVIEW', VERIFIER, NOW + 59_999).allow).toBe(true);
    expect(az(c, 'REVIEW', VERIFIER, NOW + 60_000)).toEqual(deny('STALE_AUTHORITY', 'REVIEW'));
    expect(az(c, 'REVIEW', VERIFIER, NOW + 86_400_000)).toMatchObject({ reason: 'STALE_AUTHORITY' });
    expect(az(c, 'REVIEW', VERIFIER, NOW - 1)).toMatchObject({ reason: 'STALE_AUTHORITY' });
    for (const bad of [Number.NaN, -5, 1.5, null as any]) expect(az(c, 'REVIEW', VERIFIER, bad)).toMatchObject({ reason: 'STALE_AUTHORITY' });
  });
  it('a context minted with a lifetime beyond the verifier maximum is refused', () => {
    const long = issueAuthContext({ tenantId: TENANT, invocationId: INVOCATION, actor: A, adminCheck: 'VERIFIED_ADMIN', roles: ['REVIEWER'], capabilities: ['REVIEW'], issuedAtMs: NOW, lifetimeMs: 600_000 }, SEALER, 600_000).context;
    expect(az(long, 'REVIEW')).toMatchObject({ allow: false, reason: 'STALE_AUTHORITY' });
    expect(az(long, 'REVIEW', { ...VERIFIER, maxLifetimeMs: 600_000 }).allow).toBe(true);
  });
  it('a context is bound to one invocation: a second invocation id refuses it unless the verifier is given the same id', () => {
    const c = ctx(A, ['REVIEWER']);
    expect(az(c, 'REVIEW', { ...VERIFIER, invocationId: 'invocation-test-0002' })).toEqual(deny('STALE_AUTHORITY', 'REVIEW'));
    expect(az(c, 'REVIEW', { ...VERIFIER, invocationId: INVOCATION }).allow).toBe(true);
  });
  it('a revoked administrator: the next invocation mints nothing for an admin-only set, and the old context dies with its invocation and lifetime', () => {
    const old = ctx(A, ['REVIEWER', 'APPROVER']);
    const next = issueFor(A, ['REVIEWER', 'APPROVER'], { adminCheck: 'NOT_ADMIN', capabilities: ['CONFIGURE'], invocationId: 'invocation-test-0002', issuedAtMs: NOW + 1_000 });
    expect(next.ok).toBe(false);
    expect(az(old, 'APPROVE', { ...VERIFIER, invocationId: 'invocation-test-0002' }, NOW + 1_000)).toMatchObject({ allow: false, reason: 'STALE_AUTHORITY' });
    expect(az(old, 'APPROVE', VERIFIER, NOW + 61_000)).toMatchObject({ allow: false, reason: 'STALE_AUTHORITY' });
  });
  it('verifyAuthContext rejects an invalid verifier as a programming error', () => {
    expect(() => verifyAuthContext(ctx(A), { tenantId: TENANT } as any, NOW)).toThrow('AUTH_VERIFIER_INVALID');
  });
});

describe('evaluateSeparation', () => {
  const required = { mode: 'SEPARATION_REQUIRED', explicitOptIn: false, independentApprovalEstablished: false } as const, single = { mode: 'SINGLE_ADMIN_ALLOWED', explicitOptIn: true, independentApprovalEstablished: false } as const;
  it('different actors are SEPARATED', () => {
    expect(evaluateSeparation(B, [A], required)).toEqual({ allow: true, separation: 'SEPARATED' });
  });
  it('self approval is prohibited where separation is required', () => {
    expect(evaluateSeparation(A, [A], required)).toEqual({ allow: false, reason: 'SELF_APPROVAL_PROHIBITED' });
  });
  it('approver who is ANY contributor (reviewer through two actors) is not separated', () => {
    expect(evaluateSeparation(A, [B, A, C], required)).toEqual({ allow: false, reason: 'SELF_APPROVAL_PROHIBITED' });
  });
  it('single-administrator policy allows it but records SINGLE_ADMIN, never SEPARATED', () => {
    expect(evaluateSeparation(A, [A], single)).toEqual({ allow: true, separation: 'SINGLE_ADMIN' });
    expect(evaluateSeparation(B, [A], single)).toEqual({ allow: true, separation: 'SEPARATED' });
  });
  it('unattributed approver or contributor proves nothing and is denied in both modes', () => {
    for (const cfg of [required, single]) {
      expect(evaluateSeparation(NO_ACTOR, [A], cfg)).toEqual({ allow: false, reason: 'NO_IDENTITY' });
      expect(evaluateSeparation(B, [NO_ACTOR], cfg)).toEqual({ allow: false, reason: 'NO_IDENTITY' });
      expect(evaluateSeparation(B, [], cfg)).toEqual({ allow: false, reason: 'NO_IDENTITY' });
    }
  });
  it('an unknown mode fails closed', () => {
    expect(evaluateSeparation(B, [A], { mode: 'WHATEVER' } as any)).toMatchObject({ allow: false });
  });
});


describe('module has no state', () => {
  it('authz.ts declares no top-level mutable container, let or var', () => {
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/decisions/authz.ts'), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    expect(src).not.toMatch(/^(let|var)\s/m);
    expect(src).not.toMatch(/^(export\s+)?const\s+\w+[^=\n]*=\s*new\s+(Map|Set|WeakMap|WeakSet)\b/m);
  });
  it('every module of the lane is free of top-level mutable state', () => {
    const dir = join(__dirname, '../../../../src/domain/enterprise/decisions');
    for (const f of require('fs').readdirSync(dir).filter((x: string) => x.endsWith('.ts'))) {
      const lines = readFileSync(join(dir, f), 'utf8').split('\n');
      for (const l of lines) {
        if (/^(export\s+)?(let|var)\s/.test(l)) throw new Error(`${f}: top-level let/var`);
        if (/^(export\s+)?const\s+\w+[^=]*=\s*new\s+(Map|Set|WeakMap|WeakSet)\b/.test(l)) throw new Error(`${f}: top-level mutable container`);
      }
    }
  });
});
