/** Lane 3B: role-slot authorisation and segregation of duties as pure functions. */
import { describe, it, expect } from 'vitest';
import { issueAuthContext, authorize, evaluateSeparation } from '../../../../src/domain/enterprise/decisions/authz';
import { derivePseudonym, NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';
import { testHmac } from '../../../__mocks__/enterprise-fixtures';
import { SEALER, sealerFor } from '../../../__mocks__/decisions-fixtures';
import { readFileSync } from 'fs';
import { join } from 'path';

const A = derivePseudonym('acct-alpha', testHmac()), B = derivePseudonym('acct-beta', testHmac()), C = derivePseudonym('acct-gamma', testHmac());

describe('authorize', () => {
  it('allows only the capability whose role slot was issued', () => {
    const ctx = issueAuthContext(A, ['REVIEWER'], SEALER);
    expect(authorize(ctx, 'REVIEW', SEALER)).toEqual({ allow: true, capability: 'REVIEW' });
    expect(authorize(ctx, 'APPROVE', SEALER)).toEqual({ allow: false, capability: 'APPROVE', reason: 'ROLE_NOT_ASSIGNED' });
    expect(authorize(ctx, 'MANAGE_EXCEPTIONS', SEALER)).toMatchObject({ allow: false });
  });
  it('a forged context (plain object, spread copy, lookalike) is never accepted', () => {
    const real = issueAuthContext(A, ['REVIEWER'], SEALER);
    const forged = { actor: A, roles: ['APPROVER', 'REVIEWER'] };
    const spread = { ...real, roles: ['APPROVER'] };
    for (const c of [forged, spread, null, undefined, 'APPROVER', 7, {}]) expect(authorize(c, 'APPROVE', SEALER)).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });
    expect(authorize(spread, 'REVIEW', SEALER)).toMatchObject({ allow: false });
  });
  it('the issued context cannot be elevated afterwards (frozen; source array copied)', () => {
    const roles = ['REVIEWER'];
    const ctx = issueAuthContext(A, roles, SEALER);
    roles.push('APPROVER');
    expect(authorize(ctx, 'APPROVE', SEALER).allow).toBe(false);
    expect(() => { (ctx.roles as string[]).push('APPROVER'); }).toThrow();
    expect(() => { (ctx as any).actor = B; }).toThrow();
  });
  it('issuing refuses an unknown role slot or a forged actor shape', () => {
    expect(() => issueAuthContext(A, ['ADMIN'], SEALER)).toThrow('AUTH_ROLE_INVALID');
    expect(() => issueAuthContext({ kind: 'PSEUDONYM', ref: '5b10ac8d82e05b22cc7d4ef5' } as any, ['REVIEWER'], SEALER)).toThrow('AUTH_ACTOR_INVALID');
    expect(() => issueAuthContext(A, 'REVIEWER' as any, SEALER)).toThrow('AUTH_ROLE_INVALID');
  });
  it('a context without an attributable actor is denied with NO_IDENTITY', () => {
    expect(authorize(issueAuthContext(NO_ACTOR, ['REVIEWER'], SEALER), 'REVIEW', SEALER)).toEqual({ allow: false, capability: 'REVIEW', reason: 'NO_IDENTITY' });
  });
  it('capabilities this lane does not own are denied', () => {
    expect(authorize(issueAuthContext(A, ['REVIEWER', 'APPROVER'], SEALER), 'DELETE_EVIDENCE', SEALER)).toMatchObject({ allow: false });
  });
  it('viewing history needs any issued role', () => {
    expect(authorize(issueAuthContext(A, ['APPROVER'], SEALER), 'VIEW_AUDIT_HISTORY', SEALER).allow).toBe(true);
    expect(authorize(issueAuthContext(A, [], SEALER), 'VIEW_AUDIT_HISTORY', SEALER).allow).toBe(false);
  });
});

describe('evaluateSeparation', () => {
  const required = { mode: 'SEPARATION_REQUIRED' } as const, single = { mode: 'SINGLE_ADMIN_ALLOWED' } as const;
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

describe('sealed contexts hold no module-level state', () => {
  it('two tenants with separate sealers cannot use each other\'s contexts', () => {
    const t1 = sealerFor('tenant-one-secret'), t2 = sealerFor('tenant-two-secret');
    const c1 = issueAuthContext(A, ['REVIEWER'], t1);
    expect(authorize(c1, 'REVIEW', t1).allow).toBe(true);
    expect(authorize(c1, 'REVIEW', t2)).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });
  });
  it('altering the actor or the roles of an issued context (even keeping the seal) is denied', () => {
    const real = issueAuthContext(A, ['REVIEWER'], SEALER);
    expect(authorize({ ...real, actor: B }, 'REVIEW', SEALER).allow).toBe(false);
    expect(authorize({ ...real, roles: ['REVIEWER', 'APPROVER'] }, 'APPROVE', SEALER).allow).toBe(false);
    expect(authorize({ ...real, seal: 'f'.repeat(64) }, 'REVIEW', SEALER).allow).toBe(false);
    expect(authorize({ ...real, seal: undefined }, 'REVIEW', SEALER).allow).toBe(false);
  });
  it('a sealer that is missing or returns a malformed seal fails closed', () => {
    expect(() => issueAuthContext(A, ['REVIEWER'], undefined as any)).toThrow('AUTH_SEALER_MISSING');
    expect(() => issueAuthContext(A, ['REVIEWER'], { seal: () => 'short' })).toThrow('AUTH_SEAL_INVALID');
  });
  it('authz.ts declares no top-level mutable container or let/var', () => {
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/decisions/authz.ts'), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    expect(src).not.toMatch(/^(let|var)\s/m);
    expect(src).not.toMatch(/^(export\s+)?const\s+\w+\s*(:[^=]+)?=\s*new\s+(Map|Set|WeakMap|WeakSet)\b/m);
  });
});
