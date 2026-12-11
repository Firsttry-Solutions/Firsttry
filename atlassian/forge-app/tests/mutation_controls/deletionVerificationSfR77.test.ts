// Silent-failure P1 (R77): deletion verification reports WHY something could not be verified (codes), never a bare null / constant.
import { describe, it, expect } from 'vitest';
import { countSecretsPresentOutcome, countSecretsPresent, countAuthorisedRunKeysOutcome, countAuthorisedRunKeys, directVerifyKeys, enumeratePopulation } from '../../src/infra/enterprise/deletionVerification';

describe('deletion verification outcomes (SF-P1)', () => {
  it('countSecretsPresentOutcome carries a code when the read throws; the null wrapper is unchanged', async () => {
    const rt = { secrets: { secretsPresent: async () => { throw new Error('SECRET_STORE_DOWN'); } } } as never;
    const o = await countSecretsPresentOutcome(rt);
    expect(o.ok).toBe(false); expect('code' in o && typeof o.code).toBe('string');
    expect(await countSecretsPresent(rt)).toBeNull();
    const good = await countSecretsPresentOutcome({ secrets: { secretsPresent: async () => ({ checked: 3, present: 1 }) } } as never);
    expect(good).toEqual({ ok: true, checked: 3, present: 1 });
  });
  it('countAuthorisedRunKeysOutcome carries a code when enumeration throws', async () => {
    const kv = { list: async () => { throw new Error('LIST_DOWN'); }, get: async () => { throw new Error('GET_DOWN'); } } as never;
    const o = await countAuthorisedRunKeysOutcome({ kv }, { runIds: ['job_aaaa0001'] } as never);
    expect(o.ok).toBe(false); expect('code' in o && typeof o.code).toBe('string');
    expect(await countAuthorisedRunKeys({ kv }, { runIds: ['job_aaaa0001'] } as never)).toBeNull();
  });
  it('directVerifyKeys counts unreadable keys (still reported present)', async () => {
    const kv = { async get(k: string) { if (k === 'boom') throw new Error('x'); return k === 'there' ? 1 : undefined; } };
    const r = await directVerifyKeys(kv as never, ['boom', 'there', 'gone']);
    expect(r.present.sort()).toEqual(['boom', 'there']); expect(r.unreadable).toBe(1);
  });
  it('enumeratePopulation names the code of each family it could not enumerate', async () => {
    const kv = { list: async () => { throw new Error('LIST_DOWN'); }, get: async () => { throw new Error('GET_DOWN'); } } as never;
    const c = await enumeratePopulation({ kv, entityListing: false, secrets: { installSecretPresent: async () => { throw new Error('SECRET_DOWN'); }, secretsPresent: async () => { throw new Error('x'); } } as never });
    expect(c.codes && Object.keys(c.codes).length).toBeGreaterThan(5);
    expect(c.codes?.INSTALL_SECRET).toBeTruthy(); expect(c.codes?.SECRETS_DERIVED).toBeTruthy();
    expect(c.families.INSTALL_SECRET).toBeNull();
  });
  it('a fully readable population carries no codes field', async () => {
    const kv = { list: async () => ({ keys: [], nextCursor: null }), get: async () => undefined } as never;
    const c = await enumeratePopulation({ kv, entityListing: true });
    expect(c.codes).toBeUndefined();
  });
});
