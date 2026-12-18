/** R68 ID-1 (controlled identity pilot; flag OFF by default): per-install HMAC pseudonym, erasable link record, SYSTEM_JOB actor, no extra identity attributes, complete test-data deletion. Synthetic values only. */
import { describe, it, expect } from 'vitest';
import { createInstallSecretProvider, INSTALL_SECRET_KEY, type SecretPort } from '../../../src/infra/enterprise/installSecret';
import { createActorService, identityFlagsFromEnv, IDENTITY_FLAGS_OFF } from '../../../src/infra/enterprise/actors';
import { derivePseudonym, parseActorRef, isSameActor, SYSTEM_JOB_ACTOR, NO_ACTOR, actorLogLabel } from '../../../src/domain/enterprise/actorRef';
import { buildActorLink, commitmentOf, validateActorLink } from '../../../src/domain/enterprise/actorLink';
import { createActorLinkStore } from '../../../src/infra/enterprise/actorLinkStore';
import { KEY_FAMILIES, DELETION_TOOL_WIRED_FAMILIES } from '../../../src/domain/enterprise/storageKeys';
import { RETENTION_CLASS_OF_FAMILY } from '../../../src/domain/enterprise/retention';

const fakeSecrets = (): SecretPort & { store: Map<string, unknown>; creates: number } => { const store = new Map<string, unknown>(); const p: any = { store, creates: 0, async get(k: string) { return store.get(k); }, async createOnly(k: string, v: string) { if (store.has(k)) return false; store.set(k, v); p.creates++; return true; }, async delete(k: string) { store.delete(k); } }; return p; };
const rnd = (seed: number) => ({ bytes: (n: number) => Uint8Array.from({ length: n }, (_, i) => (seed + i) & 255) });
const EPH = { hmacSha256Hex: () => 'a'.repeat(64) };

describe('per-install secret and pseudonym', () => {
  it('flag OFF (default): the secret is never created or read; ON: concurrent first use creates exactly ONE secret; the pseudonym is stable per install and differs across installs; the secret never leaks', async () => {
    const port = fakeSecrets();
    const off = createActorService({ flags: IDENTITY_FLAGS_OFF, installSecret: createInstallSecretProvider(port, rnd(1)) });
    await off.prepare(); expect(port.store.size).toBe(0); expect(off.derive('SYN_acct_1')).toEqual(NO_ACTOR);
    const on = (p: SecretPort, seed: number) => createActorService({ flags: identityFlagsFromEnv({ ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' }), installSecret: createInstallSecretProvider(p, rnd(seed)) });
    const a = on(port, 1), b = on(port, 2);
    await Promise.all([a.prepare(), b.prepare()]);
    expect(port.creates).toBe(1);
    const ra = a.resolve('SYN_acct_1', EPH), rb = b.resolve('SYN_acct_1', EPH);
    expect(ra).toMatchObject({ state: 'PERSISTABLE', persistable: true }); expect(rb.storedActor).toEqual(ra.storedActor);   // both used THE secret
    const other = fakeSecrets(); const c = on(other, 9); await c.prepare();
    expect(c.resolve('SYN_acct_1', EPH).storedActor).not.toEqual(ra.storedActor);   // per-install
    expect(JSON.stringify([ra, rb])).not.toContain(String(port.store.get(INSTALL_SECRET_KEY)));
    expect(ra.storedActor.ref).toMatch(/^ap1_[0-9a-f]{16}$/);
  });
  it('a missing, malformed or unreadable secret is SECRET_UNAVAILABLE (nothing persistable, never regenerated); before prepare the HMAC refuses', async () => {
    const flags = identityFlagsFromEnv({ ENTERPRISE_IDENTITY_PERSISTENCE: 'ON' });
    const bad = fakeSecrets(); bad.store.set(INSTALL_SECRET_KEY, 'not-hex'); const s1 = createActorService({ flags, installSecret: createInstallSecretProvider(bad, rnd(1)) }); await s1.prepare();
    expect(s1.resolve('SYN_acct_1', EPH)).toMatchObject({ state: 'SECRET_UNAVAILABLE', persistable: false }); expect(bad.store.get(INSTALL_SECRET_KEY)).toBe('not-hex');
    const boom: SecretPort = { get: async () => { throw new Error('platform'); }, createOnly: async () => true, delete: async () => undefined };
    const s2 = createActorService({ flags, installSecret: createInstallSecretProvider(boom, rnd(1)) }); await s2.prepare();
    expect(s2.resolve('SYN_acct_1', EPH).state).toBe('SECRET_UNAVAILABLE');
    const s3 = createActorService({ flags, installSecret: createInstallSecretProvider(fakeSecrets(), rnd(1)) });   // prepare() not called
    expect(s3.resolve('SYN_acct_1', EPH).state).toBe('SECRET_UNAVAILABLE');
  });
});
describe('SYSTEM_JOB actor', () => {
  it('is not a person: parses, equals nobody, has no reference, never separated or linked; a SYSTEM_JOB with a reference is rejected', () => {
    expect(parseActorRef(SYSTEM_JOB_ACTOR).ok).toBe(true);
    expect(parseActorRef({ kind: 'SYSTEM_JOB', ref: 'ap1_0123456789abcdef' }).ok).toBe(false);
    const person = derivePseudonym('SYN_acct_1', { hmacSha256Hex: () => 'b'.repeat(64) });
    expect(isSameActor(SYSTEM_JOB_ACTOR, SYSTEM_JOB_ACTOR)).toBe(false); expect(isSameActor(SYSTEM_JOB_ACTOR, person)).toBe(false);
    expect(buildActorLink('dec_' + 'a'.repeat(32), SYSTEM_JOB_ACTOR, 'c'.repeat(32))).toBeNull();
    expect(actorLogLabel(SYSTEM_JOB_ACTOR)).toBe('actor:system-job');
  });
});
describe('erasable link record and the test-data deletion path', () => {
  it('a link holds exactly {recordId, actorRef, nonce}; the commitment verifies against it and not against another record; erase one and erase all; the family is deleted by delete-all and retention-classified', async () => {
    const person = derivePseudonym('SYN_acct_1', { hmacSha256Hex: () => 'b'.repeat(64) });
    const l = buildActorLink('dec_' + 'a'.repeat(32), person, 'c'.repeat(32))!;
    expect(Object.keys(l).sort()).toEqual(['actorRef', 'nonce', 'recordId']);
    expect(validateActorLink({ ...l, displayName: 'x' })).toBeNull();                       // no extra identity attribute is accepted
    expect(commitmentOf(l)).not.toBe(commitmentOf({ ...l, recordId: 'dec_' + 'b'.repeat(32) }));
    const kv = new Map<string, unknown>();
    const store = createActorLinkStore({ get: async (k) => kv.get(k), set: async (k, v, o) => { if (o?.failIfExists && kv.has(k)) throw Object.assign(new Error('exists'), { code: 'KEY_EXISTS' }); kv.set(k, v); }, delete: async (k) => { kv.delete(k); }, list: async (p) => ({ keys: [...kv.keys()].filter((k) => k.startsWith(p)), nextCursor: null }) } as never);
    expect(await store.put(l)).toBe('CREATED'); expect(await store.put(l)).toBe('EXISTS');
    expect(await store.get(l.recordId)).toEqual(l);
    await store.erase(l.recordId); expect(await store.get(l.recordId)).toBeNull();
    await store.put(l); expect(await store.eraseAll()).toBe(1); expect(kv.size).toBe(0);
    expect(DELETION_TOOL_WIRED_FAMILIES).toContain('ACTOR_LINK'); expect(RETENTION_CLASS_OF_FAMILY.ACTOR_LINK).toBe('ACTOR_REFERENCES'); expect(KEY_FAMILIES.ACTOR_LINK.prefix).toBe('ft:gov:v1:actlink:');
  });
});
