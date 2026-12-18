// Silent-failure P1 (R77): customer verification policy attribution reads/cleanup report failures instead of claiming 'NONE'.
import { describe, it, expect } from 'vitest';
import { ACTOR_A } from '../__mocks__/decisions-fixtures';
import { attributionRig } from '../support/attributionRig.mts';
import { changeAttributionOf, changeAttributionSealingOf, proposeVerificationPolicy, resolveVerificationPolicy } from '../../src/infra/enterprise/customerVerificationPolicy';
import { PRODUCT_DEFAULT_POLICY } from '../../src/domain/enterprise/verificationPolicy';

const strict = { ...PRODUCT_DEFAULT_POLICY, humanRequiredPriorities: ['CRITICAL', 'HIGH', 'MEDIUM'], independentPriorities: ['CRITICAL', 'HIGH', 'MEDIUM'] };
const nonce = '0'.repeat(31) + '1';
const wrap = (kv: any, o: { get?: boolean; set?: boolean; del?: boolean }) => new Proxy(kv, { get: (t, p) => {
  if (p === 'get' && o.get) return async () => { throw new Error('KV_GET_DOWN'); };
  if (p === 'set' && o.set) return async () => { throw new Error('KV_SET_DOWN'); };
  if (p === 'delete' && o.del) return async () => { throw new Error('KV_DELETE_DOWN'); };
  const v = t[p]; return typeof v === 'function' ? v.bind(t) : v;
} });

describe('verification policy silent failures (SF-P1)', () => {
  it('an unreadable link store is UNREADABLE (not NONE); changeAttributionOf keeps its public mapping', async () => {
    const ar = attributionRig(); const kv: any = ar.kv;
    const r = await proposeVerificationPolicy(kv, { params: strict, expectedVersion: 0, actor: ACTOR_A as never, nowIso: new Date(Date.UTC(2026, 11, 1)).toISOString(), linkNonce: nonce });
    expect(r.status).toBe('APPLIED');
    const e = await resolveVerificationPolicy(kv);
    const broken = wrap(kv, { get: true });
    expect(await changeAttributionSealingOf(broken, e)).toBe('UNREADABLE');
    expect(await changeAttributionOf(broken, e)).toBe('ERASED_OR_MISSING');
    expect(await changeAttributionSealingOf(kv, e)).toBe('LEGACY_UNSEALED');
  });
  it('a failed activation whose orphan attribution link cannot be erased marks the thrown error', async () => {
    const ar = attributionRig(); const kv: any = ar.kv;
    const failing: any = new Proxy(kv, { get: (t, p) => {
      if (p === 'set') return async (k: string, ...a: any[]) => { if (String(k).includes('policy')) throw new Error('KV_SET_DOWN'); return t.set(k, ...a); };
      if (p === 'delete') return async () => { throw new Error('KV_DELETE_DOWN'); };
      const v = t[p]; return typeof v === 'function' ? v.bind(t) : v;
    } });
    let err: any = null;
    try { await proposeVerificationPolicy(failing, { params: strict, expectedVersion: 0, actor: ACTOR_A as never, nowIso: new Date(Date.UTC(2026, 11, 1)).toISOString(), linkNonce: nonce }); } catch (e) { err = e; }
    expect(err).not.toBeNull(); expect(err.orphanLinkNotErased).toBe(true);
  });
});
