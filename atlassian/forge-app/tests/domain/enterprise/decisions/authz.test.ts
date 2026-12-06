/** Lane 3B: role-slot authorisation and segregation of duties as pure functions. */
import { describe, it, expect } from 'vitest';
import { issueAuthContext, authorize, evaluateSeparation } from '../../../../src/domain/enterprise/decisions/authz';
import { derivePseudonym, NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';
import { testHmac } from '../../../__mocks__/enterprise-fixtures';

const A = derivePseudonym('acct-alpha', testHmac()), B = derivePseudonym('acct-beta', testHmac()), C = derivePseudonym('acct-gamma', testHmac());

describe('authorize', () => {
  it('allows only the capability whose role slot was issued', () => {
    const ctx = issueAuthContext(A, ['REVIEWER']);
    expect(authorize(ctx, 'REVIEW')).toEqual({ allow: true, capability: 'REVIEW' });
    expect(authorize(ctx, 'APPROVE')).toEqual({ allow: false, capability: 'APPROVE', reason: 'ROLE_NOT_ASSIGNED' });
    expect(authorize(ctx, 'MANAGE_EXCEPTIONS')).toMatchObject({ allow: false });
  });
  it('a forged context (plain object, spread copy, lookalike) is never accepted', () => {
    const real = issueAuthContext(A, ['REVIEWER']);
    const forged = { actor: A, roles: ['APPROVER', 'REVIEWER'] };
    const spread = { ...real, roles: ['APPROVER'] };
    for (const c of [forged, spread, null, undefined, 'APPROVER', 7, {}]) expect(authorize(c, 'APPROVE')).toMatchObject({ allow: false, reason: 'ROLE_NOT_ASSIGNED' });
    expect(authorize(spread, 'REVIEW')).toMatchObject({ allow: false });
  });
  it('the issued context cannot be elevated afterwards (frozen; source array copied)', () => {
    const roles = ['REVIEWER'];
    const ctx = issueAuthContext(A, roles);
    roles.push('APPROVER');
    expect(authorize(ctx, 'APPROVE').allow).toBe(false);
    expect(() => { (ctx.roles as string[]).push('APPROVER'); }).toThrow();
    expect(() => { (ctx as any).actor = B; }).toThrow();
  });
  it('issuing refuses an unknown role slot or a forged actor shape', () => {
    expect(() => issueAuthContext(A, ['ADMIN'])).toThrow('AUTH_ROLE_INVALID');
    expect(() => issueAuthContext({ kind: 'PSEUDONYM', ref: '5b10ac8d82e05b22cc7d4ef5' } as any, ['REVIEWER'])).toThrow('AUTH_ACTOR_INVALID');
    expect(() => issueAuthContext(A, 'REVIEWER' as any)).toThrow('AUTH_ROLE_INVALID');
  });
  it('a context without an attributable actor is denied with NO_IDENTITY', () => {
    expect(authorize(issueAuthContext(NO_ACTOR, ['REVIEWER']), 'REVIEW')).toEqual({ allow: false, capability: 'REVIEW', reason: 'NO_IDENTITY' });
  });
  it('capabilities this lane does not own are denied', () => {
    expect(authorize(issueAuthContext(A, ['REVIEWER', 'APPROVER']), 'DELETE_EVIDENCE')).toMatchObject({ allow: false });
  });
  it('viewing history needs any issued role', () => {
    expect(authorize(issueAuthContext(A, ['APPROVER']), 'VIEW_AUDIT_HISTORY').allow).toBe(true);
    expect(authorize(issueAuthContext(A, []), 'VIEW_AUDIT_HISTORY').allow).toBe(false);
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
