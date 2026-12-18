import { describe, it, expect } from 'vitest';
import { applyObservation, buildExceptionsView, emptyLedger } from '../../../../src/domain/enterprise/exceptions';
import { materialFactsHash, materialityRuleFor, DEFAULT_RULE, MATERIALITY_RULES, type MaterialityRule } from '../../../../src/domain/enterprise/exceptions/materiality';
import { CTX, F, KEY, T, obs, run } from './hardeningFixtures.mts';

const SET_RULE: MaterialityRule = { observationTimes: ['observedAtUtc'], setArrays: ['grants'] };
const hash = (f: object, r: MaterialityRule = SET_RULE) => materialFactsHash(f as never, r);

describe('C. fingerprint materiality: per-class rules, not a global drop of timestamps and sets', () => {
  it('a pure observation timestamp does not change the hash; a changed material timestamp does', () => {
    const base = { grants: ['a'], exceptionExpiresAtUtc: T(10), approvalValidUntilUtc: T(20), reviewDeadlineUtc: T(30), accessExpiresAtUtc: T(40), observedAtUtc: T(1) };
    expect(hash({ ...base, observedAtUtc: T(5) })).toBe(hash(base));
    for (const k of ['exceptionExpiresAtUtc', 'approvalValidUntilUtc', 'reviewDeadlineUtc', 'accessExpiresAtUtc']) expect(hash({ ...base, [k]: T(11) }), k).not.toBe(hash(base));
  });
  it('an array is a set only where the rule declares its field; every other array is sequence-significant', () => {
    expect(hash({ grants: ['a', 'b'] })).toBe(hash({ grants: ['b', 'a'] }));                       // declared set
    expect(hash({ approvalChain: ['owner', 'security'] })).not.toBe(hash({ approvalChain: ['security', 'owner'] }));   // not declared: order matters
    expect(hash({ steps: [{ g: ['a', 'b'] }] })).not.toBe(hash({ steps: [{ g: ['b', 'a'] }] }));
    expect(hash({ nested: { grants: ['x', 'y'] } })).toBe(hash({ nested: { grants: ['y', 'x'] } }));  // a declared field is matched at any depth
    expect(hash({ a: 1, b: 2 })).toBe(hash({ b: 2, a: 1 }));                                        // key order never matters
  });
  it('an unregistered class gets the conservative default: well-known observation times dropped, no set arrays, other timestamps material', () => {
    expect(materialityRuleFor('SOME_NEW_RULE')).toBe(DEFAULT_RULE);
    const d = (f: object) => materialFactsHash(f as never, DEFAULT_RULE);
    expect(d({ g: ['a', 'b'], collectedAtUtc: T(1) })).toBe(d({ g: ['a', 'b'], collectedAtUtc: T(2) }));
    expect(d({ g: ['a', 'b'] })).not.toBe(d({ g: ['b', 'a'] }));
    expect(d({ expiresAtUtc: T(1) })).not.toBe(d({ expiresAtUtc: T(2) }));
    expect(Object.keys(MATERIALITY_RULES)).toEqual(expect.arrayContaining(['PUBLIC_PROJECT_ACCESS', 'ANY_LOGGED_IN_BROWSE', 'DIRECT_USER_GRANTS']));
  });
  it('in the ledger: a changed expiry changes the fingerprint and is a recorded change; a new observation time does not', () => {
    const ctx = CTX();
    const l1 = run(emptyLedger(), obs('r1', 1, [F({ facts: { grants: ['a', 'b'], expiresAtUtc: T(20), observedAtUtc: T(1) } })]), ctx).ledger;
    const l2 = run(l1, obs('r2', 2, [F({ facts: { grants: ['b', 'a'], expiresAtUtc: T(20), observedAtUtc: T(2) } })]), ctx).ledger;
    const same = run(l2, obs('r2b', 3, [F({ facts: { grants: ['a', 'b'], expiresAtUtc: T(20), observedAtUtc: T(3) } })]), ctx).ledger.entries[KEY];
    expect(same.fingerprint).toBe(l1.entries[KEY].fingerprint); expect(same.lastChangedUtc).toBe(l2.entries[KEY].lastChangedUtc); expect(same.previous?.factsChanged).toBe(false);
    const moved = run(l1, obs('r3', 2, [F({ facts: { grants: ['a', 'b'], expiresAtUtc: T(25), observedAtUtc: T(2) } })]), ctx).ledger.entries[KEY];
    expect(moved.fingerprint).not.toBe(l1.entries[KEY].fingerprint); expect(moved.previous?.factsChanged).toBe(true); expect(moved.lastChangedUtc).toBe(T(2));
    expect(buildExceptionsView(run(l1, obs('r3', 2, [F({ facts: { grants: ['a', 'b'], expiresAtUtc: T(25) } })]), ctx).ledger).quiet.unchangedNonCritical).toBe(1);
  });
  it('in the ledger: a reordered sequence-significant list is a material change for an unregistered class; the registered set field is not', () => {
    const ctx = CTX();
    const seq = (order: string[]) => F({ findingId: 'NEW_CLASS_RULE', facts: { approvalChain: order } });
    const a = run(emptyLedger(), obs('r1', 1, [seq(['owner', 'security'])]), ctx).ledger;
    const re = run(a, obs('r2', 2, [seq(['security', 'owner'])]), ctx).ledger.entries[Object.keys(a.entries)[0]];
    expect(re.fingerprint).not.toBe(a.entries[Object.keys(a.entries)[0]].fingerprint);
    const g = run(emptyLedger(), obs('r1', 1, [F({ facts: { grants: ['a', 'b'] } })]), ctx).ledger;
    expect(run(g, obs('r2', 2, [F({ facts: { grants: ['b', 'a'] } })]), ctx).ledger.entries[KEY].fingerprint).toBe(g.entries[KEY].fingerprint);
  });
  it('a custom registry is honoured and facts that are too deep are refused as INVALID', () => {
    const reg = { CUSTOM: { observationTimes: [], setArrays: ['xs'] } as MaterialityRule };
    const ctx = { ...CTX(), materiality: reg };
    const f = (xs: string[], seenAtUtc: string) => F({ findingId: 'CUSTOM', facts: { xs, seenAtUtc } });
    const a = run(emptyLedger(), obs('r1', 1, [f(['1', '2'], T(1))]), ctx).ledger, key = Object.keys(a.entries)[0];
    expect(run(a, obs('r2', 2, [f(['2', '1'], T(1))]), ctx).ledger.entries[key].fingerprint).toBe(a.entries[key].fingerprint);
    expect(run(a, obs('r3', 2, [f(['1', '2'], T(2))]), ctx).ledger.entries[key].fingerprint).not.toBe(a.entries[key].fingerprint);   // here seenAtUtc is declared material
    let deep: Record<string, unknown> = {}; const root = deep; for (let i = 0; i < 40; i++) { const n = {}; deep.n = n; deep = n; }
    expect(applyObservation(emptyLedger(), obs('r9', 1, [F({ facts: root as never })]), CTX()).status).toBe('INVALID');
  });
});
