/** Lane 1 / stable resource identities beyond projects: key/name are labels, ids are identity, an absent id means identity UNVERIFIED. Accounts: opaque non-persistent token only. */
import { describe, it, expect } from 'vitest';
import {
  resourceIdentityOf, relateResources, diffResourceInventories, AccountTokenScope, sameAccount, RESOURCE_KINDS,
} from '../../../../src/domain/enterprise/resourceIdentity';
import { createGovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';
import { RAW_ACCOUNT_IDS } from '../../../__mocks__/enterprise-fixtures';

describe('resourceIdentityOf', () => {
  it('uses the id as identity and the name/key as a label, per kind', () => {
    expect(resourceIdentityOf('GROUP', { groupId: 'g-1', name: 'devs' })).toEqual({ kind: 'GROUP', id: 'g-1', label: 'devs', verified: true });
    expect(resourceIdentityOf('ROLE', { id: 10002, name: 'Administrators' })).toEqual({ kind: 'ROLE', id: '10002', label: 'Administrators', verified: true });
    expect(resourceIdentityOf('PERMISSION_SCHEME', { id: 10100, name: 'Default' })).toEqual({ kind: 'PERMISSION_SCHEME', id: '10100', label: 'Default', verified: true });
    expect(resourceIdentityOf('PROJECT', { id: '10001', key: 'ABC' })).toEqual({ kind: 'PROJECT', id: '10001', label: 'ABC', verified: true });
  });
  it('an absent, empty or non-scalar id makes the identity UNVERIFIED (never promoted from the name)', () => {
    for (const rec of [{ name: 'devs' }, { groupId: '', name: 'devs' }, { groupId: null, name: 'devs' }, { groupId: { x: 1 }, name: 'devs' }, { groupId: ['a'], name: 'devs' }]) {
      expect(resourceIdentityOf('GROUP', rec as any)).toEqual({ kind: 'GROUP', id: null, label: 'devs', verified: false });
    }
    expect(resourceIdentityOf('ROLE', { name: 'x' }).verified).toBe(false);
    expect(resourceIdentityOf('PERMISSION_SCHEME', null as any)).toEqual({ kind: 'PERMISSION_SCHEME', id: null, label: null, verified: false });
  });
  it('ACCOUNT identities cannot be built from a record: accounts are only ever tokens', () => {
    expect(() => resourceIdentityOf('ACCOUNT' as any, { accountId: RAW_ACCOUNT_IDS[0] })).toThrow();
    expect(() => resourceIdentityOf('NOPE' as any, {})).toThrow();
    expect([...RESOURCE_KINDS].sort()).toEqual(['ACCOUNT', 'GROUP', 'PERMISSION_SCHEME', 'PROJECT', 'ROLE']);
  });
  it('never echoes labels that look like identifiers into the identity (labels of e-mail shape are dropped)', () => {
    expect(resourceIdentityOf('GROUP', { groupId: 'g-1', name: 'jane.doe@example.com' }).label).toBeNull();
  });
});

describe('relateResources (renames and reuse)', () => {
  const g = (id: any, name: any) => resourceIdentityOf('GROUP', { groupId: id, name });
  it('same id, renamed label: the SAME resource', () => { expect(relateResources(g('1', 'old'), g('1', 'new'))).toBe('SAME_RESOURCE_RENAMED'); });
  it('same id same label', () => { expect(relateResources(g('1', 'a'), g('1', 'a'))).toBe('SAME_RESOURCE_SAME_LABEL'); });
  it('same label, different id (name reused by another group): DIFFERENT resource', () => { expect(relateResources(g('1', 'a'), g('2', 'a'))).toBe('DIFFERENT_RESOURCE_SAME_LABEL'); });
  it('different id and label', () => { expect(relateResources(g('1', 'a'), g('2', 'b'))).toBe('DIFFERENT_RESOURCE'); });
  it('an unverified side never matches: not by name, not at all', () => {
    expect(relateResources(g(null, 'a'), g('1', 'a'))).toBe('IDENTITY_UNVERIFIED');
    expect(relateResources(g(null, 'a'), g(null, 'a'))).toBe('IDENTITY_UNVERIFIED');
  });
  it('different kinds with the same id never match', () => {
    expect(relateResources(resourceIdentityOf('ROLE', { id: '1', name: 'x' }), g('1', 'x'))).toBe('KIND_MISMATCH');
  });
});

describe('diffResourceInventories', () => {
  it('reports renames, label reuse, disappeared and new by id; unverified entries are counted and never matched; duplicates are flagged', () => {
    const older = [{ groupId: '1', name: 'a' }, { groupId: '2', name: 'b' }, { name: 'noid' }, { groupId: '3', name: 'c' }, { groupId: '3', name: 'c2' }];
    const newer = [{ groupId: '1', name: 'a2' }, { groupId: '9', name: 'b' }, { name: 'noid' }];
    const d = diffResourceInventories('GROUP', older, newer);
    expect(d.renamed).toEqual([{ id: '1', from: 'a', to: 'a2' }]);
    expect(d.labelReused).toEqual([{ label: 'b', olderId: '2', newerId: '9' }]);
    expect(d.missingFromNewer).toEqual(['2']);
    expect(d.newInNewer).toEqual(['9']);
    expect(d.unverified).toEqual({ older: 1, newer: 1 });
    expect(d.duplicateIds.older).toEqual(['3']);
    expect(d.identityComplete).toBe(false);
  });
  it('is deterministic regardless of order and refuses non-array input', () => {
    const o = [{ id: '1', name: 'a' }, { id: '2', name: 'b' }], n = [{ id: '2', name: 'b2' }, { id: '1', name: 'a2' }];
    expect(diffResourceInventories('ROLE', o, n)).toEqual(diffResourceInventories('ROLE', [...o].reverse(), [...n].reverse()));
    expect(() => diffResourceInventories('ROLE', null as any, [])).toThrow();
  });
});

describe('account tokens: opaque, non-persistent', () => {
  const scope = (salt = 'salt-A') => new AccountTokenScope(() => salt);
  it('the same identifier gives the same token inside one scope; another scope gives an unlinkable token; the raw identifier is not retained or derivable from the token', () => {
    const a = scope('A'), b = scope('B');
    const t1 = a.tokenFor(RAW_ACCOUNT_IDS[0]), t2 = a.tokenFor(RAW_ACCOUNT_IDS[0]);
    expect(sameAccount(t1, t2)).toBe(true);
    expect(sameAccount(t1, a.tokenFor(RAW_ACCOUNT_IDS[1]))).toBe(false);
    expect(sameAccount(t1, b.tokenFor(RAW_ACCOUNT_IDS[0]))).toBe(false);
    expect(JSON.stringify(Object.getOwnPropertyNames(a))).not.toContain(RAW_ACCOUNT_IDS[0]);
    expect(String(t1)).not.toContain(RAW_ACCOUNT_IDS[0]);
  });
  it('a token cannot be serialised or stored: JSON.stringify throws, and a governance record refuses it in its payload', () => {
    const t = scope().tokenFor(RAW_ACCOUNT_IDS[0]);
    expect(() => JSON.stringify({ t })).toThrow(/ACCOUNT_TOKEN_NOT_PERSISTABLE/);
    const r = createGovernanceRecord({ kind: 'DECISION', idempotencyKey: 'decision:tok:v1', createdAtUtc: '2026-12-05T10:00:00.000Z', actor: NO_ACTOR, payload: { who: t } as any });
    expect(r.ok).toBe(false);
  });
  it('rejects invalid identifiers and invalid salts without echoing them', () => {
    const s = scope();
    for (const bad of ['', '   ', 'x'.repeat(200), 5 as any, null as any]) { let m = ''; try { s.tokenFor(bad); } catch (e: any) { m = String(e.message); } expect(m).toMatch(/ACCOUNT_TOKEN_INPUT_INVALID/); }
    expect(() => new AccountTokenScope(() => '')).toThrow();
    let m = ''; try { s.tokenFor('has space'); } catch (e: any) { m = String(e.message); } expect(m).not.toContain('has space');
  });
  it('sameAccount refuses non-tokens (a hand-built object never equals a token)', () => {
    const t = scope().tokenFor('acct-1');
    expect(sameAccount(t, { value: 'x' } as any)).toBe(false);
    expect(sameAccount(null as any, t)).toBe(false);
  });
});
