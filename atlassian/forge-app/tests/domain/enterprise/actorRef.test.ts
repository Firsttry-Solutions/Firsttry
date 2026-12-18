/**
 * Lane 1 / ActorRef: opaque pseudonymous actor reference. The identity model is undecided (privacy assessment pending), so the type is swappable
 * and carries NO raw Atlassian account id, display name or e-mail address.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { inspect } from 'util';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { NO_ACTOR, derivePseudonym, parseActorRef, isSameActor, actorLogLabel, containsDirectIdentifier, ACTOR_REF_PATTERN, type ActorHmac } from '../../../src/domain/enterprise/actorRef';
import { createGovernanceRecord } from '../../../src/domain/enterprise/governanceRecord';
import { testHmac, RAW_ACCOUNT_IDS, RAW_EMAIL } from '../../__mocks__/enterprise-fixtures';

afterEach(() => vi.restoreAllMocks());

describe('shape', () => {
  it('NONE has a null ref and is frozen', () => {
    expect(NO_ACTOR).toEqual({ kind: 'NONE', ref: null });
    expect(Object.isFrozen(NO_ACTOR)).toBe(true);
  });
  it('a derived pseudonym has exactly the fields kind and ref', () => {
    const a = derivePseudonym(RAW_ACCOUNT_IDS[0], testHmac());
    expect(Object.keys(a).sort()).toEqual(['kind', 'ref']);
    expect(a.kind).toBe('PSEUDONYM');
    expect(a.ref).toMatch(ACTOR_REF_PATTERN);
    expect(Object.isFrozen(a)).toBe(true);
  });
});

describe('derivation through an injected HMAC (secret provider is an interface only)', () => {
  it('is deterministic per install secret and unlinkable across secrets', () => {
    const a1 = derivePseudonym(RAW_ACCOUNT_IDS[0], testHmac('secret-A'));
    const a2 = derivePseudonym(RAW_ACCOUNT_IDS[0], testHmac('secret-A'));
    const b = derivePseudonym(RAW_ACCOUNT_IDS[0], testHmac('secret-B'));
    expect(a1).toEqual(a2);
    expect(a1.ref).not.toBe(b.ref);
  });
  it('different people in one install get different references', () => {
    const h = testHmac();
    expect(derivePseudonym(RAW_ACCOUNT_IDS[0], h).ref).not.toBe(derivePseudonym(RAW_ACCOUNT_IDS[1], h).ref);
  });
  it('the HMAC message is domain-separated and is the only thing the provider sees', () => {
    const seen: string[] = [];
    const h: ActorHmac = { hmacSha256Hex: (m) => { seen.push(m); return 'a'.repeat(64); } };
    derivePseudonym('acct-1', h);
    expect(seen).toEqual(['ft-actor:v1:acct-1']);
  });
  it('the reference does not contain the account id or any substring of it', () => {
    for (const id of RAW_ACCOUNT_IDS) {
      const ref = derivePseudonym(id, testHmac()).ref as string;
      expect(ref).not.toContain(id);
      expect(ref).not.toContain(id.slice(0, 8));
    }
  });
  it('fails closed on a provider that returns garbage, without echoing the input', () => {
    for (const out of ['', 'xyz', 'g'.repeat(64), 'A'.repeat(64), null as any, 5 as any]) {
      let message = '';
      try { derivePseudonym(RAW_ACCOUNT_IDS[1], { hmacSha256Hex: () => out }); } catch (e: any) { message = String(e?.message); }
      expect(message).toMatch(/ACTOR_PSEUDONYM_DERIVATION_FAILED/);
      expect(message).not.toContain(RAW_ACCOUNT_IDS[1]);
    }
  });
  it('rejects empty, non-string, oversized or whitespace account ids without echoing them', () => {
    const h = testHmac();
    for (const bad of ['', '   ', 'has space', 'x'.repeat(200), 5 as any, null as any]) {
      let message = '';
      try { derivePseudonym(bad, h); } catch (e: any) { message = String(e?.message); }
      expect(message).toMatch(/ACTOR_INPUT_INVALID/);
      if (typeof bad === 'string' && bad.trim()) expect(message).not.toContain(bad);
    }
  });
  it('a throwing provider propagates; nothing is swallowed and the account id is not added to the error', () => {
    const h: ActorHmac = { hmacSha256Hex: () => { throw new Error('secret store unavailable'); } };
    expect(() => derivePseudonym(RAW_ACCOUNT_IDS[0], h)).toThrow('secret store unavailable');
  });
});

describe('raw identifiers cannot be constructed into the type', () => {
  it.each([...RAW_ACCOUNT_IDS, RAW_EMAIL, 'Jane Doe'])('parseActorRef rejects %s as a reference', (raw) => {
    const r = parseActorRef({ kind: 'PSEUDONYM', ref: raw });
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain(raw);
  });
  it('rejects extra identity-bearing fields, wrong kinds and NONE carrying a ref', () => {
    for (const bad of [
      { kind: 'PSEUDONYM', ref: 'ap1_' + '0'.repeat(16), accountId: RAW_ACCOUNT_IDS[0] },
      { kind: 'PSEUDONYM', ref: 'ap1_' + '0'.repeat(16), displayName: 'Jane' },
      { kind: 'PSEUDONYM', ref: 'ap1_' + '0'.repeat(16), emailAddress: RAW_EMAIL },
      { kind: 'ACCOUNT', ref: RAW_ACCOUNT_IDS[0] },
      { kind: 'NONE', ref: 'ap1_' + '0'.repeat(16) },
      { kind: 'PSEUDONYM', ref: null },
      { kind: 'PSEUDONYM' }, null, 'ap1_' + '0'.repeat(16), 7,
    ]) expect(parseActorRef(bad as any).ok).toBe(false);
  });
  it('accepts exactly what derivePseudonym and NO_ACTOR produce (round trip through JSON)', () => {
    const a = derivePseudonym('acct-1', testHmac());
    for (const x of [a, NO_ACTOR]) {
      const p = parseActorRef(JSON.parse(JSON.stringify(x)));
      expect(p.ok && p.value).toEqual(x);
    }
  });
  it('a governance record refuses a hand-built actor that holds an account id', () => {
    for (const id of RAW_ACCOUNT_IDS) {
      const r = createGovernanceRecord({ kind: 'DECISION', idempotencyKey: 'decision:x:v1', createdAtUtc: '2026-12-01T10:00:00.000Z', actor: { kind: 'PSEUDONYM', ref: id } as any, payload: {} });
      expect(r.ok).toBe(false);
    }
  });
  it('containsDirectIdentifier recognises account-id and e-mail shapes and nothing in a hash or numeric id', () => {
    for (const bad of [...RAW_ACCOUNT_IDS, RAW_EMAIL, `x ${RAW_ACCOUNT_IDS[0]} y`]) expect(containsDirectIdentifier(bad)).toBe(true);
    for (const ok of ['a'.repeat(64), '10001', 'F1:10001', '2026-12-01T10:00:00.000Z', 'ap1_0123456789abcdef', '1764583200000']) expect(containsDirectIdentifier(ok)).toBe(false);
  });
});

describe('serialisations and logs contain no identifier', () => {
  it('JSON, String, util.inspect, spread and log label of an actor never contain the account id', () => {
    for (const id of RAW_ACCOUNT_IDS) {
      const a = derivePseudonym(id, testHmac());
      const outs = [JSON.stringify(a), String(a), inspect(a, { depth: 5 }), JSON.stringify({ ...a }), actorLogLabel(a), JSON.stringify([a, a])];
      for (const o of outs) { expect(o).not.toContain(id); expect(containsDirectIdentifier(o)).toBe(false); }
    }
  });
  it('a full record carrying an actor serialises without any identifier', () => {
    const a = derivePseudonym(RAW_ACCOUNT_IDS[1], testHmac());
    const r = createGovernanceRecord({ kind: 'APPROVAL', idempotencyKey: 'approval:rev-1:v1', createdAtUtc: '2026-12-01T10:00:00.000Z', actor: a, payload: { decision: 'APPROVED' } });
    expect(r.ok).toBe(true);
    const text = JSON.stringify(r);
    expect(text).not.toContain(RAW_ACCOUNT_IDS[1]);
    expect(containsDirectIdentifier(text)).toBe(false);
  });
  it('derivation and parsing write nothing to the console', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(m => vi.spyOn(console, m).mockImplementation(() => undefined));
    const a = derivePseudonym(RAW_ACCOUNT_IDS[0], testHmac());
    parseActorRef(a); parseActorRef({ kind: 'PSEUDONYM', ref: RAW_ACCOUNT_IDS[0] }); actorLogLabel(a);
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
  it('the log label is redacted to a short prefix and says nothing for NONE', () => {
    const a = derivePseudonym('acct-1', testHmac());
    expect(actorLogLabel(a)).toBe(`actor:${(a.ref as string).slice(0, 8)}`);
    expect(actorLogLabel(NO_ACTOR)).toBe('actor:none');
  });
});

describe('isSameActor (separation-of-duties primitive)', () => {
  it('equal pseudonyms match; NONE never matches anything, including itself', () => {
    const h = testHmac(); const a = derivePseudonym('acct-1', h); const a2 = derivePseudonym('acct-1', h); const b = derivePseudonym('acct-2', h);
    expect(isSameActor(a, a2)).toBe(true);
    expect(isSameActor(a, b)).toBe(false);
    expect(isSameActor(NO_ACTOR, NO_ACTOR)).toBe(false);
    expect(isSameActor(a, NO_ACTOR)).toBe(false);
  });
});

describe('static gate: the module family carries no personal-data field names', () => {
  const dir = join(__dirname, '../../../src/domain/enterprise');
  const files = readdirSync(dir).filter(f => f.endsWith('.ts'));
  it('displayName / emailAddress / emailaddress never appear in any module', () => {
    for (const f of files) expect(readFileSync(join(dir, f), 'utf8'), f).not.toMatch(/displayName|emailAddress|accountEmail|userEmail/);
  });
  it('the word accountId appears only in actorRef.ts (the derivation input), never in a record or evidence type', () => {
    for (const f of files) {
      const src = readFileSync(join(dir, f), 'utf8');
      if (f === 'actorRef.ts') continue;
      expect(src, f).not.toMatch(/accountId/);
    }
  });
});

/** R77 1e: the e-mail shape was rewritten from a {1,64} local-part run (a rescan of up to 64 characters at every start position, ~6 ms per 30 KB descriptor string, the cause of a cold-install test timeout) to a one-character local part; it must stay BOOLEAN-EQUIVALENT. */
describe('containsDirectIdentifier: e-mail shape is boolean-equivalent to the former pattern and linear in the text length', () => {
  const FORMER = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}/;
  const NOT_EMAIL_ONLY = (s: string) => !/(?<![0-9A-Za-z])[0-9a-f]{24}(?![0-9A-Za-z])/.test(s) && !/(?<![0-9A-Za-z])\d{4,8}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9A-Za-z])/i.test(s);
  it('agrees with the former pattern on a fixed corpus and on 20000 pseudo-random strings over the e-mail alphabet', () => {
    const corpus = ['a@b.co', 'user.name+tag@example.org', '@b.co', 'a@b', 'a@.co', 'x@y.z', 'x@yy.zz', 'a@b.c0', 'foo@bar.baz.qux', '-@a.bb', '%@a.bb', 'a b@c.dd', 'user@@host.com', 'a@b.cc.', 'plain text', '', '@', 'a@', 'name@exa_mple.com', 'x'.repeat(100) + '@h.io', 'x'.repeat(100) + '@', '@' + 'x'.repeat(300) + '.io', 'a@' + 'b'.repeat(300) + '.io', 'a@b.' + 'c'.repeat(30)];
    for (const c of corpus) expect(containsDirectIdentifier(c) || false, JSON.stringify(c)).toBe(FORMER.test(c) || !NOT_EMAIL_ONLY(c));
    let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; }; const alpha = 'ab9.-_%+@ @.xYz.'.split('');
    for (let i = 0; i < 20000; i += 1) { const n = 1 + (rnd() % 24); let t = ''; for (let j = 0; j < n; j += 1) t += alpha[rnd() % alpha.length]; if (NOT_EMAIL_ONLY(t)) expect(containsDirectIdentifier(t), JSON.stringify(t)).toBe(FORMER.test(t)); }
  });
  it('NEGATIVE CONTROL for the work bound: a 30 KB run of local-part characters is scanned without a per-position rescan (far below the ~6 ms the former pattern needed), and a real address inside long text is still found', () => {
    const big = 'x'.repeat(30_000); const t0 = performance.now(); for (let i = 0; i < 100; i += 1) containsDirectIdentifier(big); const per = (performance.now() - t0) / 100;
    expect(per).toBeLessThan(3); expect(containsDirectIdentifier(big + ' someone@example.com ' + big)).toBe(true); expect(containsDirectIdentifier(big)).toBe(false);
  });
});
