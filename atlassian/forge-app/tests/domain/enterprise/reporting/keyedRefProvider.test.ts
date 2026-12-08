/** R76: installation-isolated keyed reference provider over a FAKE kvs secret store (no Forge, no egress). */
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createKeyedRefProvider, REF_SECRET_KEY_PREFIX, REF_MAX_GENERATIONS } from '../../../../src/infra/enterprise/keyedRefProvider';
import { forgeSecretPort, type SecretPort } from '../../../../src/infra/enterprise/installSecret';

const fakeKvs = (fail?: { get?: boolean }) => {
  const m = new Map<string, unknown>(); const log: string[] = [];
  const kvs = {
    async getSecret(k: string) { log.push(`get ${k}`); if (fail?.get) throw new Error(`boom ${[...m.values()].join()}`); return m.get(k); },
    async setSecret(k: string, v: unknown, o?: { keyPolicy?: string }) { if (o?.keyPolicy === 'FAIL_IF_EXISTS' && m.has(k)) { const e: any = new Error('exists'); e.status = 409; throw e; } m.set(k, v); },
    async deleteSecret(k: string) { m.delete(k); },
  };
  return { m, log, port: forgeSecretPort(kvs) as SecretPort };
};
const rnd = { bytes: (n: number) => new Uint8Array(randomBytes(n)) };
const mk = async (port: SecretPort, id = 'install-A') => { const p = createKeyedRefProvider(port, rnd, id); await p.prepare(); return p; };

describe('keyed reference provider (R76)', () => {
  it('deterministic within an installation; created once, create-only; secret stays in secret storage', async () => {
    const f = fakeKvs(); const a = await mk(f.port); const b = await mk(f.port);
    expect(a.keyed('issue-ref').hmacSha256Hex('x')).toBe(b.keyed('issue-ref').hmacSha256Hex('x'));
    expect([...f.m.keys()]).toEqual([`${REF_SECRET_KEY_PREFIX}1`]); expect(a.generation()).toBe(1);
  });
  it('installation isolation: different store (and different installation id over the same secret) never correlate', async () => {
    const a = await mk(fakeKvs().port); const b = await mk(fakeKvs().port);
    expect(a.keyed('issue-ref').hmacSha256Hex('x')).not.toBe(b.keyed('issue-ref').hmacSha256Hex('x'));
    const f = fakeKvs(); const s1 = await mk(f.port, 'install-A'); const s2 = await mk(f.port, 'install-B');
    expect(s1.keyed('issue-ref').hmacSha256Hex('x')).not.toBe(s2.keyed('issue-ref').hmacSha256Hex('x'));
  });
  it('purpose separation: the same message under different purposes differs; unknown purpose refused; no keyed() before prepare', async () => {
    const f = fakeKvs(); const p = await mk(f.port);
    expect(p.keyed('issue-ref').hmacSha256Hex('x')).not.toBe(p.keyed('source-head-ref').hmacSha256Hex('x'));
    expect(() => p.keyed('other' as never)).toThrow('REF_PURPOSE_INVALID');
    expect(() => createKeyedRefProvider(f.port, rnd, 'i').keyed('issue-ref')).toThrow('REF_KEY_UNAVAILABLE');
  });
  it('rotation: old generation destroyed, old references no longer recompute, new ones differ; a second provider sees the new generation', async () => {
    const f = fakeKvs(); const p = await mk(f.port); const before = p.keyed('issue-ref').hmacSha256Hex('x');
    expect(await p.rotate()).toBe(2); expect([...f.m.keys()]).toEqual([`${REF_SECRET_KEY_PREFIX}2`]);
    expect(p.keyed('issue-ref').hmacSha256Hex('x')).not.toBe(before);
    const q = await mk(f.port); expect(q.generation()).toBe(2); expect(q.keyed('issue-ref').hmacSha256Hex('x')).toBe(p.keyed('issue-ref').hmacSha256Hex('x'));
  });
  it('a crash between create and delete leaves two generations: the highest is used, the next rotation cleans up', async () => {
    const f = fakeKvs(); await mk(f.port); f.m.set(`${REF_SECRET_KEY_PREFIX}2`, 'ab'.repeat(32));
    const p = await mk(f.port); expect(p.generation()).toBe(2); await p.rotate(); expect([...f.m.keys()]).toEqual([`${REF_SECRET_KEY_PREFIX}3`]);
  });
  it('rotation fails closed when exhausted', async () => {
    const f = fakeKvs(); f.m.set(`${REF_SECRET_KEY_PREFIX}${REF_MAX_GENERATIONS}`, 'cd'.repeat(32)); const p = await mk(f.port);
    await expect(p.rotate()).rejects.toThrow('REF_ROTATION_EXHAUSTED');
  });
  it('deletion = erasure: keys gone, keyed() unusable, a later prepare creates a FRESH key (old references never match)', async () => {
    const f = fakeKvs(); const p = await mk(f.port); const before = p.keyed('issue-ref').hmacSha256Hex('x');
    await p.erase(); expect(f.m.size).toBe(0); expect(() => p.keyed('issue-ref')).toThrow('REF_KEY_UNAVAILABLE');
    await p.prepare(); expect(p.keyed('issue-ref').hmacSha256Hex('x')).not.toBe(before);
  });
  it('concurrent first use yields exactly one key', async () => {
    const f = fakeKvs(); const [a, b] = await Promise.all([mk(f.port), mk(f.port)]);
    expect(f.m.size).toBe(1); expect(a.keyed('issue-ref').hmacSha256Hex('x')).toBe(b.keyed('issue-ref').hmacSha256Hex('x'));
  });
  it('no key material in errors: a malformed secret and a failing store both give only REF_KEY_UNAVAILABLE', async () => {
    const f = fakeKvs(); f.m.set(`${REF_SECRET_KEY_PREFIX}1`, 'not-hex-SECRETVALUE');
    await expect(createKeyedRefProvider(f.port, rnd, 'i').prepare()).rejects.toThrow(/^REF_KEY_UNAVAILABLE$/);
    const g = fakeKvs({ get: true }); g.m.set('k', 'SECRETVALUE');
    await expect(createKeyedRefProvider(g.port, rnd, 'i').prepare()).rejects.toThrow(/^REF_KEY_UNAVAILABLE$/);
    expect(() => createKeyedRefProvider(f.port, rnd, 'bad id!')).toThrow('REF_INSTALLATION_ID_INVALID');
  });
});
