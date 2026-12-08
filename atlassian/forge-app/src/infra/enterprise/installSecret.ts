/**
 * Per-install actor secret (R68, owner decision ID-1: controlled identity pilot; flag ENTERPRISE_IDENTITY_PERSISTENCE stays default OFF; staging with owner-controlled accounts
 * only). Tier-1 design (r66_actor_identity_and_retention_design.md 2.5): 32 random bytes in Forge SECRET storage (`kvs.setSecret`, never a KVS value), generation 1, created with a
 * create-only write so concurrent first use yields exactly ONE secret (the loser re-reads). The secret is never returned, logged or put in an error; `actorHmac()` exists only after
 * `prepare()` succeeded in THIS invocation; a missing, malformed or unreadable secret is SECRET_UNAVAILABLE (never regenerated silently). Nothing here is reachable while the flag is OFF
 * (the actor service never calls `prepare`). Rotation is not implemented (generation 1 only: stated limit).
 */
import { createHmac } from 'node:crypto';
import type { ActorHmac } from '../../domain/enterprise/actorRef';
import type { InstallActorSecretProvider } from './actors';
import type { RandomPort } from './sealer';

export const INSTALL_SECRET_KEY = 'ft:gov:v1:actsec:1';
export interface SecretPort {
  get(key: string): Promise<unknown>;
  /** Create-only. false = the key already exists (nothing written). Any other failure propagates. */
  createOnly(key: string, value: string): Promise<boolean>;
  delete(key: string): Promise<void>;
}
const HEX = /^[0-9a-f]{64}$/;

export interface PreparedSecretProvider extends InstallActorSecretProvider { prepare(): Promise<void>; /** R76: loads an EXISTING secret only (never creates one). false = there is none, so no pseudonym was ever derived under it. */ prepareExisting(): Promise<boolean> }
export function createInstallSecretProvider(port: SecretPort, random: RandomPort): PreparedSecretProvider {
  let secret: string | null = null;
  return {
    async prepareExisting() {
      secret = null;
      const v = await port.get(INSTALL_SECRET_KEY);
      if (v === undefined || v === null) return false;
      if (typeof v !== 'string' || !HEX.test(v)) throw new Error('SECRET_UNAVAILABLE');
      secret = v; return true;
    },
    async prepare() {
      secret = null;
      let v = await port.get(INSTALL_SECRET_KEY);
      if (v === undefined || v === null) {
        const bytes = random.bytes(32);
        if (!(bytes instanceof Uint8Array) || bytes.length !== 32) throw new Error('SECRET_UNAVAILABLE');
        const fresh = Buffer.from(bytes).toString('hex');
        if (!(await port.createOnly(INSTALL_SECRET_KEY, fresh))) v = await port.get(INSTALL_SECRET_KEY);   // lost the race: the winner's secret is THE secret
        else v = fresh;
      }
      if (typeof v !== 'string' || !HEX.test(v)) throw new Error('SECRET_UNAVAILABLE');
      secret = v;
    },
    actorHmac(): ActorHmac {
      const s = secret;
      if (s === null) throw new Error('SECRET_UNAVAILABLE');
      return { hmacSha256Hex: (m: string) => createHmac('sha256', Buffer.from(s, 'hex')).update(m, 'utf8').digest('hex') };
    },
  };
}

/** The Forge binding: `kvs.getSecret`, `kvs.setSecret(... FAIL_IF_EXISTS)`, `kvs.deleteSecret`. Injected `kvs` (no Forge import here). */
export function forgeSecretPort(kvs: { getSecret(k: string): Promise<unknown>; setSecret(k: string, v: unknown, o?: unknown): Promise<unknown>; deleteSecret(k: string): Promise<void> }): SecretPort {
  const exists = (e: any): boolean => /already.?exist|key.?exist|conflict/i.test(`${e?.code ?? ''} ${e?.message ?? ''}`) || e?.responseDetails?.status === 409 || e?.status === 409 || e?.responseDetails?.status === 412;
  return {
    get: (k) => kvs.getSecret(k),
    async createOnly(k, v) { try { await kvs.setSecret(k, v, { keyPolicy: 'FAIL_IF_EXISTS' }); return true; } catch (e) { if (exists(e)) return false; throw e; } },
    delete: (k) => kvs.deleteSecret(k),
  };
}
